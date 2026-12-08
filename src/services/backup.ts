import { compressSync, decompressSync, strFromU8, strToU8 } from 'fflate';
import {
  collection,
  doc,
  getDocs,
  serverTimestamp,
  Timestamp,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, firebaseConfig } from '../config/firebase';
import type {
  CashTransaction,
  Expense,
  MarriageAid,
  MarriageAidDisbursement,
  PaymentRecord,
  SystemUser,
} from '../types';
import { APP_SYSTEM_INFO, fromHalalas, getTodayIsoDate, toHalalas } from '../utils/formatters';
import { computeUnifiedFundBalance } from '../utils/fundBalance';
import { firestoreService, getCurrentActor } from './firestore';
import { assertAuthorized } from './rbac';

export const BACKUP_COLLECTIONS = [
  'fund_settings',
  'groups',
  'year_configs',
  'members',
  'member_directory',
  'system_users',
  'member_subscriptions',
  'dues',
  'payments',
  'cash_transactions',
  'financial_transactions',
  'qittat',
  'qitta_payments',
  'qitta_transactions',
  'marriage_aids',
  'marriage_aid_disbursements',
  'marriage_aid_transactions',
  'expenses',
  'audit_logs',
  'counters',
  'custom_permissions',
] as const;

export type BackupCollection = (typeof BACKUP_COLLECTIONS)[number];

/** Append-only / immutable ledgers where delete or overwrite is blocked by accounting rules & firestore.rules. */
export const IMMUTABLE_LEDGER_COLLECTIONS = new Set<BackupCollection>([
  'payments',
  'cash_transactions',
  'financial_transactions',
  'qitta_payments',
  'qitta_transactions',
  'marriage_aid_disbursements',
  'marriage_aid_transactions',
  'audit_logs',
]);

/** Collections where Firestore rules forbid delete (`allow delete: if false`). */
export const NON_DELETABLE_COLLECTIONS = new Set<BackupCollection>([
  ...IMMUTABLE_LEDGER_COLLECTIONS,
  'fund_settings',
  'qittat',
  'marriage_aids',
  'expenses',
  'counters',
  'system_users',
]);

export interface BackupManifest {
  projectName: string;
  projectId: string;
  databaseId?: string;
  createdAt: string;
  backupVersion: string;
  schemaVersion: string;
  appVersion?: string;
  createdByUid?: string;
  createdByName?: string;
  checksumAlgorithm?: string;
  collections: {
    name: string;
    count: number;
  }[];
  totalDocuments: number;
  integrityHash: string;
}

export interface BackupData {
  manifest: BackupManifest;
  collections: Record<string, any[]>;
}

export interface EncryptedBackup {
  version: number;
  algorithm: string;
  iterations?: number;
  encoding?: 'base64-gzip' | 'legacy-utf8';
  salt: string;
  iv: string;
  ciphertext: string;
  manifest: BackupManifest;
}

export interface RestoreOptions {
  mode: 'missing-only' | 'update-existing' | 'full-snapshot';
  collections?: BackupCollection[];
  confirmFullSnapshot?: boolean;
  currentBackupTaken?: boolean;
  actorUid?: string;
  actorName?: string;
  actor?: SystemUser | null;
  skipCompatibilityCheck?: boolean;
}

export interface RestorePreview {
  collections: {
    name: string;
    backupCount: number;
    currentCount: number;
    toAdd: number;
    toUpdate: number;
    toDelete: number;
    conflicts: Array<{ id: string; field: string; current: any; backup: any }>;
  }[];
  totalToAdd: number;
  totalToUpdate: number;
  totalToDelete: number;
  warnings: string[];
}

export interface BackupCompatibilityResult {
  compatible: boolean;
  errors: string[];
  warnings: string[];
}

export interface ReferentialIntegrityResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  checkedCount: number;
}

export interface BalanceVerificationReport {
  verified: boolean;
  preRestoreBalanceHalalas: number;
  expectedPostBalanceHalalas: number;
  actualPostRestoreBalanceHalalas: number;
  deltaHalalas: number;
  preRestoreBalance: number;
  actualPostRestoreBalance: number;
}

export interface RestoreResult {
  success: boolean;
  restored: number;
  updated: number;
  skipped: number;
  deleted: number;
  rolledBack: boolean;
  rollbackDetails?: string[];
  safetySnapshotManifest?: BackupManifest;
  safetySnapshot?: BackupData;
  balanceVerification?: BalanceVerificationReport;
  postRestoreCounts?: Record<string, number>;
  warnings: string[];
  errors: string[];
  details: string[];
}

export type BackupWriteOpType = 'set' | 'delete';

export interface BackupWriteOperation {
  collection: BackupCollection;
  docId: string;
  type: BackupWriteOpType;
  data?: Record<string, any>;
}

export interface BackupFirestoreAdapter {
  listCollection(collectionName: BackupCollection): Promise<Array<Record<string, any>>>;
  commitOperationsChunked(
    ops: BackupWriteOperation[],
    options?: { chunkSize?: number }
  ): Promise<void>;
  logAuditAction?(entry: {
    action: string;
    section: 'backup';
    performedByUid: string;
    performedByName: string;
    performedByRole: string;
    targetEntityType: string;
    targetEntityId?: string;
    description: string;
    previousValues?: Record<string, any> | null;
    newValues?: Record<string, any> | null;
    status: 'success' | 'failure';
    details?: Record<string, any>;
  }): Promise<void>;
}

const DEFAULT_BATCH_CHUNK_SIZE = 400;

export function isBackupEncryptionSupported(): boolean {
  return typeof globalThis.crypto !== 'undefined' && Boolean(globalThis.crypto.subtle);
}

function ensureWebCryptoAvailable(): SubtleCrypto {
  if (!isBackupEncryptionSupported()) {
    throw new Error('ميزة التشفير الآمن (Web Crypto AES-GCM) غير متوفرة في هذا المتصفح أو البيئة.');
  }
  return globalThis.crypto.subtle;
}

function enforceBackupAuthorization(
  usingCustomAdapter: boolean,
  explicitActor?: SystemUser | null
): void {
  // Always enforce when an explicit actor is supplied OR when operating against real Firestore
  if (explicitActor !== undefined) {
    const check = assertAuthorized(explicitActor, 'backup:manage');
    if (!check.ok) throw new Error(check.error);
    return;
  }
  if (!usingCustomAdapter) {
    const check = assertAuthorized(getCurrentActor(), 'backup:manage');
    if (!check.ok) throw new Error(check.error);
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode(...slice);
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

function base64ToUint8(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const matches = hex.match(/.{2}/g);
  if (!matches) {
    throw new Error('تنسيق التشفير غير صالح.');
  }
  return new Uint8Array(matches.map((byte) => parseInt(byte, 16)));
}

export async function generateIntegrityHash(data: string): Promise<string> {
  const subtle = ensureWebCryptoAvailable();
  const encoder = new TextEncoder();
  const dataBuffer = encoder.encode(data);
  const hashBuffer = await subtle.digest('SHA-256', dataBuffer);
  return bytesToHex(new Uint8Array(hashBuffer));
}

export async function computeBackupPayloadHash(
  manifestWithoutHash: Omit<BackupManifest, 'integrityHash'> & { integrityHash?: string },
  collections: Record<string, any[]>
): Promise<string> {
  const normalizedManifest: BackupManifest = {
    ...manifestWithoutHash,
    integrityHash: '',
  };
  return generateIntegrityHash(
    JSON.stringify({
      manifest: normalizedManifest,
      collections,
    })
  );
}

async function deriveKey(password: string, salt: Uint8Array, iterations = 100000): Promise<CryptoKey> {
  const subtle = ensureWebCryptoAvailable();
  const encoder = new TextEncoder();
  const keyMaterial = await subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt.buffer.slice(salt.byteOffset, salt.byteOffset + salt.byteLength) as ArrayBuffer,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptBackupBytes(
  payloadBytes: Uint8Array,
  password: string
): Promise<EncryptedBackup> {
  const subtle = ensureWebCryptoAvailable();
  if (!password || password.length < 4) {
    throw new Error('يرجى إدخال كلمة مرور صالحة لتشفير النسخة الاحتياطية.');
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const iterations = 100000;
  const key = await deriveKey(password, salt, iterations);

  const ciphertext = await subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    payloadBytes.buffer.slice(
      payloadBytes.byteOffset,
      payloadBytes.byteOffset + payloadBytes.byteLength
    ) as ArrayBuffer
  );

  return {
    version: 2,
    algorithm: 'AES-GCM-256-PBKDF2',
    iterations,
    encoding: 'base64-gzip',
    salt: bytesToHex(salt),
    iv: bytesToHex(iv),
    ciphertext: bytesToHex(new Uint8Array(ciphertext)),
    manifest: null as any,
  };
}

export async function encryptBackup(data: string, password: string): Promise<EncryptedBackup> {
  const compressed = compressSync(strToU8(data));
  return encryptBackupBytes(compressed, password);
}

export async function decryptBackupBytes(
  encrypted: EncryptedBackup,
  password: string
): Promise<Uint8Array> {
  const subtle = ensureWebCryptoAvailable();
  if (!encrypted || !encrypted.salt || !encrypted.iv || !encrypted.ciphertext) {
    throw new Error('ملف النسخة الاحتياطية غير مكتمل أو تنسيقه غير مدعوم.');
  }
  const salt = hexToBytes(encrypted.salt);
  const iv = hexToBytes(encrypted.iv);
  const ciphertext = hexToBytes(encrypted.ciphertext);
  const key = await deriveKey(password, salt, encrypted.iterations ?? 100000);

  try {
    const decrypted = await subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(iv) },
      key,
      ciphertext.buffer.slice(
        ciphertext.byteOffset,
        ciphertext.byteOffset + ciphertext.byteLength
      ) as ArrayBuffer
    );
    return new Uint8Array(decrypted);
  } catch {
    throw new Error('فشل فك التشفير: كلمة المرور غير صحيحة أو الملف تالف.');
  }
}

export async function decryptBackup(encrypted: EncryptedBackup, password: string): Promise<string> {
  const plainBytes = await decryptBackupBytes(encrypted, password);
  if (encrypted.encoding === 'base64-gzip' || encrypted.version >= 2) {
    try {
      return strFromU8(decompressSync(plainBytes));
    } catch {
      return new TextDecoder().decode(plainBytes);
    }
  }
  return new TextDecoder().decode(plainBytes);
}

function convertTimestamps(obj: any): any {
  if (obj === null || obj === undefined) return obj;
  if (obj instanceof Timestamp || (typeof obj === 'object' && typeof obj.toMillis === 'function')) {
    return { __type: 'timestamp', value: obj.toMillis() };
  }
  if (obj instanceof Date) {
    return { __type: 'date', value: obj.toISOString() };
  }
  if (typeof obj === 'object' && typeof obj.toDate === 'function') {
    return { __type: 'timestamp', value: obj.toDate().getTime() };
  }
  if (Array.isArray(obj)) {
    return obj.map(convertTimestamps);
  }
  if (typeof obj === 'object') {
    const result: Record<string, any> = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = convertTimestamps(value);
    }
    return result;
  }
  return obj;
}

function restoreTimestamps(obj: any): any {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'object' && obj.__type === 'timestamp' && typeof obj.value === 'number') {
    return Timestamp.fromMillis(obj.value);
  }
  if (typeof obj === 'object' && obj.__type === 'date' && typeof obj.value === 'string') {
    return new Date(obj.value);
  }
  if (Array.isArray(obj)) {
    return obj.map(restoreTimestamps);
  }
  if (typeof obj === 'object') {
    const result: Record<string, any> = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = restoreTimestamps(value);
    }
    return result;
  }
  return obj;
}

const EXCLUDED_BACKUP_SECRET_KEYS = new Set([
  'password',
  'password_hash',
  'passwordhash',
  'temporary_password',
  'temporarypassword',
  'temp_password',
  'sessions_revoked_at',
  'sessionsrevokedat',
  'session_token',
  'sessiontoken',
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'id_token',
  'idtoken',
  'api_key',
  'apikey',
  'private_key',
  'privatekey',
  'client_secret',
  'clientsecret',
  'service_account',
  'serviceaccount',
  'secret',
]);

function stripSecretsRecursively(value: any, depth = 0): any {
  if (depth > 8 || value === null || value === undefined) return value;
  if (
    value instanceof Date ||
    value instanceof Timestamp ||
    (typeof value === 'object' && (typeof value.toMillis === 'function' || typeof value.toDate === 'function'))
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripSecretsRecursively(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [key, val] of Object.entries(value)) {
      const normalized = key.toLowerCase().replace(/[^a-z0-9_]/g, '');
      if (
        EXCLUDED_BACKUP_SECRET_KEYS.has(normalized) ||
        normalized.includes('password') ||
        normalized.includes('private_key') ||
        normalized.includes('client_secret') ||
        normalized.endsWith('_token') ||
        normalized.endsWith('token') && normalized !== 'tokencount'
      ) {
        continue;
      }
      out[key] = stripSecretsRecursively(val, depth + 1);
    }
    return out;
  }
  return value;
}

function sanitizeExportedDocument(_collectionName: BackupCollection, rawDoc: Record<string, any>): Record<string, any> {
  return stripSecretsRecursively(rawDoc) as Record<string, any>;
}

function stripDocIdForWrite(docObj: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [key, val] of Object.entries(docObj)) {
    if (key === 'id') continue;
    out[key] = restoreTimestamps(val);
  }
  return out;
}

function normalizeForComparison(docObj: Record<string, any> | undefined): Record<string, any> | undefined {
  if (!docObj) return undefined;
  return convertTimestamps(docObj);
}

function createRealFirestoreAdapter(): BackupFirestoreAdapter {
  return {
    async listCollection(collectionName: BackupCollection): Promise<Array<Record<string, any>>> {
      const snap = await getDocs(collection(db, collectionName));
      return snap.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      }));
    },

    async commitOperationsChunked(
      ops: BackupWriteOperation[],
      options?: { chunkSize?: number }
    ): Promise<void> {
      if (ops.length === 0) return;
      const chunkSize = Math.max(1, Math.min(450, options?.chunkSize ?? DEFAULT_BATCH_CHUNK_SIZE));
      for (let i = 0; i < ops.length; i += chunkSize) {
        const chunk = ops.slice(i, i + chunkSize);
        const batch = writeBatch(db);
        for (const op of chunk) {
          const ref = doc(db, op.collection, op.docId);
          if (op.type === 'delete') {
            batch.delete(ref);
          } else {
            const payload = stripDocIdForWrite(op.data ?? {});
            if (op.collection === 'audit_logs' && !payload.timestamp) {
              payload.timestamp = serverTimestamp();
            }
            batch.set(ref, payload);
          }
        }
        await batch.commit();
      }
    },

    async logAuditAction(entry) {
      await firestoreService.logAuditAction({
        ...entry,
        businessDate: getTodayIsoDate(),
      });
    },
  };
}

export async function createBackup(
  projectName: string,
  projectId: string = firebaseConfig.projectId ?? '',
  options?: {
    adapter?: BackupFirestoreAdapter;
    recordAudit?: boolean;
    collections?: BackupCollection[];
    actorUid?: string;
    actorName?: string;
    actor?: SystemUser | null;
  }
): Promise<BackupData> {
  enforceBackupAuthorization(Boolean(options?.adapter), options?.actor);
  const adapter = options?.adapter ?? createRealFirestoreAdapter();
  const targetCols = options?.collections?.length ? options.collections : BACKUP_COLLECTIONS;

  const collections: Record<string, any[]> = {};
  const manifestCollections: BackupManifest['collections'] = [];
  let totalDocuments = 0;

  for (const colName of targetCols) {
    const rawDocs = await adapter.listCollection(colName);
    const sanitizedAndConverted = rawDocs.map((d) =>
      convertTimestamps(sanitizeExportedDocument(colName, d))
    );
    collections[colName] = sanitizedAndConverted;
    manifestCollections.push({ name: colName, count: sanitizedAndConverted.length });
    totalDocuments += sanitizedAndConverted.length;
  }

  const actor = getCurrentActor();
  const manifestWithoutHash: Omit<BackupManifest, 'integrityHash'> = {
    projectName: projectName || APP_SYSTEM_INFO.projectNameAr,
    projectId: projectId || firebaseConfig.projectId || '',
    databaseId: firebaseConfig.firestoreDatabaseId,
    createdAt: new Date().toISOString(),
    backupVersion: '2.0.0',
    schemaVersion: APP_SYSTEM_INFO.schemaVersion,
    appVersion: APP_SYSTEM_INFO.appVersion,
    createdByUid: options?.actorUid ?? auth.currentUser?.uid ?? actor?.id ?? '',
    createdByName: options?.actorName ?? actor?.name ?? 'مدير الصندوق',
    checksumAlgorithm: 'SHA-256',
    collections: manifestCollections,
    totalDocuments,
  };

  const integrityHash = await computeBackupPayloadHash(manifestWithoutHash, collections);
  const finalManifest: BackupManifest = {
    ...manifestWithoutHash,
    integrityHash,
  };

  if (options?.recordAudit && (actor || auth.currentUser || options?.adapter?.logAuditAction)) {
    if (adapter.logAuditAction) {
      await adapter
        .logAuditAction({
          action: 'backup_created',
          section: 'backup',
          performedByUid: options?.actorUid ?? auth.currentUser?.uid ?? actor?.id ?? 'system',
          performedByName: options?.actorName ?? actor?.name ?? 'مدير الصندوق',
          performedByRole: actor?.role ?? 'مدير الصندوق',
          targetEntityType: 'backup',
          targetEntityId: finalManifest.integrityHash.slice(0, 16),
          description: `إنشاء نسخة احتياطية مشفرة (${totalDocuments} سجل عبر ${manifestCollections.length} مجموعة)`,
          newValues: {
            totalDocuments,
            collectionsCount: manifestCollections.length,
            schemaVersion: finalManifest.schemaVersion,
          },
          status: 'success',
          details: {
            projectId: finalManifest.projectId,
            databaseId: finalManifest.databaseId,
            totalDocuments,
            integrityHash: finalManifest.integrityHash,
          },
        })
        .catch(() => {});
    }
  }

  return { manifest: finalManifest, collections };
}

export async function createEncryptedBackupFile(
  projectName: string,
  projectId: string,
  password: string,
  options?: { adapter?: BackupFirestoreAdapter; recordAudit?: boolean; actor?: SystemUser | null }
): Promise<{ blob: Blob; uint8Bytes: Uint8Array; filename: string; manifest: BackupManifest }> {
  // Refuse to read/export if Web Crypto AES-GCM is unavailable or caller lacks permission
  enforceBackupAuthorization(Boolean(options?.adapter), options?.actor);
  ensureWebCryptoAvailable();
  const backupData = await createBackup(projectName, projectId, {
    adapter: options?.adapter,
    recordAudit: options?.recordAudit ?? true,
    actor: options?.actor,
  });

  const jsonString = JSON.stringify({
    manifest: backupData.manifest,
    collections: backupData.collections,
  });

  // Compress to binary gzip, then convert safely via base64 inside AES-GCM plaintext OR encrypt bytes directly
  const compressedBytes = compressSync(strToU8(jsonString));
  const encodedCompressed = uint8ToBase64(compressedBytes);
  const encrypted = await encryptBackupBytes(strToU8(encodedCompressed), password);

  const finalBackup: EncryptedBackup = {
    ...encrypted,
    version: 2,
    encoding: 'base64-gzip',
    manifest: backupData.manifest,
  };

  const outputString = JSON.stringify(finalBackup);
  const uint8Bytes = strToU8(outputString);
  const blob = new Blob([outputString], { type: 'application/json' });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeName = (projectName || 'Supervision_Fund').replace(/\s+/g, '_');
  const filename = `${safeName}_backup_${timestamp}.sfb`;

  return { blob, uint8Bytes, filename, manifest: backupData.manifest };
}

export const MAX_BACKUP_TEXT_BYTES = 25 * 1024 * 1024; // 25 MB encrypted text limit
export const MAX_DECOMPRESSED_BACKUP_BYTES = 50 * 1024 * 1024; // 50 MB expanded payload limit
const FORBIDDEN_COLLECTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeDecompressUtf8(input: Uint8Array): string {
  const expanded = decompressSync(input);
  if (expanded.byteLength > MAX_DECOMPRESSED_BACKUP_BYTES) {
    throw new Error('حجم بيانات النسخة الاحتياطية بعد فك الضغط يتجاوز الحد الآمن المسموح به.');
  }
  return strFromU8(expanded);
}

export async function verifyAndDecryptBackupText(
  text: string,
  password: string
): Promise<BackupData> {
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('ملف النسخة الاحتياطية فارغ أو غير صالح.');
  }
  if (text.length > MAX_BACKUP_TEXT_BYTES) {
    throw new Error('حجم ملف النسخة الاحتياطية يتجاوز الحد الأقصى المسموح به (25 ميجابايت).');
  }
  let encrypted: EncryptedBackup;
  try {
    encrypted = JSON.parse(text) as EncryptedBackup;
  } catch {
    throw new Error('ملف النسخة الاحتياطية ليس بصيغة JSON/SFB صالحة.');
  }
  if (!encrypted || !encrypted.ciphertext || !encrypted.manifest) {
    throw new Error('بنية ملف النسخة الاحتياطية غير مكتملة أو تالفة.');
  }

  const plainBytes = await decryptBackupBytes(encrypted, password);
  let jsonString: string;
  if (encrypted.encoding === 'base64-gzip' || encrypted.version >= 2) {
    const base64OrPlain = new TextDecoder().decode(plainBytes);
    try {
      const compressedBytes = base64ToUint8(base64OrPlain);
      jsonString = safeDecompressUtf8(compressedBytes);
    } catch (err) {
      if (err instanceof Error && err.message.includes('الحد الآمن')) throw err;
      throw new Error('فشل فك ضغط بيانات النسخة الاحتياطية: الملف تالف.');
    }
  } else {
    // Legacy v1 fallback
    try {
      jsonString = safeDecompressUtf8(plainBytes);
    } catch (err) {
      if (err instanceof Error && err.message.includes('الحد الآمن')) throw err;
      const legacyText = new TextDecoder().decode(plainBytes);
      jsonString = safeDecompressUtf8(strToU8(legacyText));
    }
  }

  let parsed: { manifest: BackupManifest; collections: Record<string, any[]> };
  try {
    parsed = JSON.parse(jsonString);
  } catch {
    throw new Error('تعذر قراءة محتوى النسخة بعد فك التشفير: البيانات تالفة.');
  }

  const manifest = parsed.manifest;
  const collections = parsed.collections;
  if (!manifest || !collections || typeof collections !== 'object' || Array.isArray(collections)) {
    throw new Error('بيانات النسخة الاحتياطية غير مكتملة.');
  }

  // Verify full-payload integrityHash (v2) OR legacy manifest-only hash (v1)
  if ((encrypted.version ?? 1) >= 2 || manifest.backupVersion?.startsWith('2.')) {
    const computedHash = await computeBackupPayloadHash(manifest, collections);
    if (computedHash !== manifest.integrityHash) {
      throw new Error('فشل التحقق من سلامة الملف (SHA-256): تم تعديل البيانات أو تلف الملف.');
    }
  } else {
    const computedLegacy = await generateIntegrityHash(
      JSON.stringify({ ...manifest, integrityHash: '' })
    );
    if (computedLegacy !== manifest.integrityHash) {
      throw new Error('فشل التحقق من سلامة الملف: ملف تالف أو معدل.');
    }
  }

  const restoredCollections: Record<string, any[]> = Object.create(null);
  for (const [colName, docs] of Object.entries(collections)) {
    if (FORBIDDEN_COLLECTION_KEYS.has(colName)) {
      throw new Error('ملف النسخة الاحتياطية يحتوي على اسم مجموعة غير آمن.');
    }
    restoredCollections[colName] = Array.isArray(docs) ? docs : [];
  }

  return { manifest, collections: restoredCollections };
}

export async function verifyAndDecryptBackup(
  file: File,
  password: string
): Promise<BackupData> {
  if (!file || file.size <= 0) {
    throw new Error('ملف النسخة الاحتياطية فارغ.');
  }
  if (file.size > MAX_BACKUP_TEXT_BYTES) {
    throw new Error('حجم ملف النسخة الاحتياطية يتجاوز الحد الأقصى المسموح به (25 ميجابايت).');
  }
  const text = await file.text();
  return verifyAndDecryptBackupText(text, password);
}

export function checkBackupCompatibility(
  backup: BackupData,
  targetProjectId: string = firebaseConfig.projectId ?? '',
  targetDatabaseId: string = firebaseConfig.firestoreDatabaseId ?? ''
): BackupCompatibilityResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const m = backup.manifest;

  if (!m) {
    errors.push('النسخة لا تحتوي على ترويسة بيانات (Manifest) صالحة.');
    return { compatible: false, errors, warnings };
  }

  if (m.projectId && targetProjectId && m.projectId !== targetProjectId) {
    errors.push(
      `عدم تطابق معرف المشروع: النسخة تخص (${m.projectId}) والمشروع الحالي (${targetProjectId}).`
    );
  }

  if (m.databaseId && targetDatabaseId && m.databaseId !== targetDatabaseId) {
    warnings.push(
      `اختلاف معرف قاعدة البيانات: النسخة من (${m.databaseId}) والقاعدة الحالية (${targetDatabaseId}).`
    );
  }

  const schemaMajor = String(m.schemaVersion || '1.0').split('.')[0];
  const currentMajor = APP_SYSTEM_INFO.schemaVersion.split('.')[0];
  if (schemaMajor !== currentMajor) {
    warnings.push(
      `اختلاف إصدار مخطط البيانات: إصدار النسخة (${m.schemaVersion}) والإصدار الحالي (${APP_SYSTEM_INFO.schemaVersion}).`
    );
  }

  if (!backup.collections || Object.keys(backup.collections).length === 0) {
    errors.push('ملف النسخة الاحتياطية فارغ ولا يحتوي على أي مجموعات.');
  }

  return {
    compatible: errors.length === 0,
    errors,
    warnings,
  };
}

export function validateBackupReferentialIntegrity(backup: BackupData): ReferentialIntegrityResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  let checkedCount = 0;

  const cols = backup.collections || {};
  const groups = cols.groups ?? [];
  const members = cols.members ?? [];
  const yearConfigs = cols.year_configs ?? [];
  const dues = cols.dues ?? [];
  const payments = cols.payments ?? [];
  const qittat = cols.qittat ?? [];
  const qittaPayments = cols.qitta_payments ?? [];
  const aids = cols.marriage_aids ?? [];
  const aidDisbursements = cols.marriage_aid_disbursements ?? [];

  const groupIds = new Set(groups.map((g: any) => String(g.id)));
  const memberIds = new Set(members.map((m: any) => String(m.id)));
  const yearSet = new Set(yearConfigs.map((y: any) => Number(y.year ?? y.id)));
  const qittaIds = new Set(qittat.map((q: any) => String(q.id)));
  const aidIds = new Set(aids.map((a: any) => String(a.id)));

  if (groups.length > 0) {
    for (const m of members) {
      checkedCount++;
      const gId = String(m.group_id ?? m.groupId ?? '');
      if (!gId || !groupIds.has(gId)) {
        errors.push(`العضو "${m.name ?? m.id}" يشير إلى مجموعة غير موجودة (${gId || 'فارغ'}).`);
      }
    }
  }

  if (members.length > 0) {
    for (const d of dues) {
      checkedCount++;
      const mId = String(d.member_id ?? d.memberId ?? '');
      if (!mId || !memberIds.has(mId)) {
        errors.push(`المستحق "${d.id}" يشير إلى عضو غير موجود (${mId}).`);
      }
      if (yearSet.size > 0 && d.year !== undefined && !yearSet.has(Number(d.year))) {
        warnings.push(`المستحق "${d.id}" يخص سنة مالية (${d.year}) غير معرفة في year_configs.`);
      }
    }

    for (const p of payments) {
      checkedCount++;
      const mId = String(p.member_id ?? p.memberId ?? '');
      if (!mId || !memberIds.has(mId)) {
        errors.push(`الدفعة "${p.receipt_number ?? p.id}" تشير إلى عضو غير موجود (${mId}).`);
      }
    }

    for (const a of aids) {
      checkedCount++;
      const mId = String(a.member_id ?? a.memberId ?? '');
      if (!mId || !memberIds.has(mId)) {
        errors.push(`طلب معونة الزواج "${a.request_number ?? a.id}" يشير إلى عضو غير موجود (${mId}).`);
      }
    }
  }

  // Check for duplicate document IDs in any collection & duplicate cash_transactions idempotency keys
  for (const [colName, docs] of Object.entries(cols)) {
    if (!Array.isArray(docs)) continue;
    const seenIds = new Set<string>();
    for (const d of docs) {
      checkedCount++;
      const docId = String(d?.id ?? '').trim();
      if (!docId) continue;
      if (seenIds.has(docId)) {
        errors.push(`تكرار معرف المستند (${docId}) داخل المجموعة "${colName}".`);
      } else {
        seenIds.add(docId);
      }
    }
  }

  const seenIdempotencyKeys = new Set<string>();
  for (const ct of cols.cash_transactions ?? []) {
    const key = String(ct?.idempotency_key ?? ct?.idempotencyKey ?? '').trim();
    if (!key) continue;
    checkedCount++;
    if (seenIdempotencyKeys.has(key)) {
      errors.push(`تكرار مفتاح عدم التكرار المالي (${key}) في دفتر الحركات النقدية cash_transactions.`);
    } else {
      seenIdempotencyKeys.add(key);
    }
  }

  if (qittaIds.size > 0) {
    for (const qp of qittaPayments) {
      checkedCount++;
      const qId = String(qp.qitta_id ?? qp.qittaId ?? '');
      if (!qId || !qittaIds.has(qId)) {
        errors.push(`دفعة القطة "${qp.receipt_number ?? qp.id}" تشير إلى قطة غير موجودة (${qId}).`);
      }
    }
    for (const qt of cols.qitta_transactions ?? []) {
      checkedCount++;
      const qId = String(qt.qitta_id ?? qt.qittaId ?? '');
      if (!qId || !qittaIds.has(qId)) {
        errors.push(`حركة القطة "${qt.id}" تشير إلى قطة غير موجودة (${qId}).`);
      }
    }
  }

  if (aidIds.size > 0) {
    for (const dis of aidDisbursements) {
      checkedCount++;
      const aId = String(dis.aid_id ?? dis.aidId ?? '');
      if (!aId || !aidIds.has(aId)) {
        errors.push(`سند صرف المعونة "${dis.voucher_number ?? dis.id}" يشير إلى معونة غير موجودة (${aId}).`);
      }
    }
    for (const mt of cols.marriage_aid_transactions ?? []) {
      checkedCount++;
      const aId = String(mt.aid_id ?? mt.aidId ?? '');
      if (!aId || !aidIds.has(aId)) {
        errors.push(`حركة معونة الزواج "${mt.id}" تشير إلى معونة غير موجودة (${aId}).`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    checkedCount,
  };
}

function mapRawDocsToBalanceInput(collections: Record<string, any[]>) {
  const payments: PaymentRecord[] = (collections.payments ?? []).map((d) => ({
    id: String(d.id),
    entryType: d.entry_type === 'reversal' ? 'reversal' : 'payment',
    isReversed: Boolean(d.is_reversed),
    memberId: String(d.member_id ?? d.memberId ?? ''),
    memberName: String(d.member_name ?? d.memberName ?? ''),
    nationalId: String(d.national_id ?? d.nationalId ?? ''),
    groupId: String(d.group_id ?? d.groupId ?? ''),
    groupName: String(d.group_name ?? d.groupName ?? ''),
    year: Number(d.year ?? 0),
    monthsLabel: String(d.months_label ?? d.monthsLabel ?? ''),
    dueAmount: fromHalalas(Number(d.due_halalas_snapshot ?? 0)),
    amount:
      d.amount_halalas !== undefined
        ? fromHalalas(Number(d.amount_halalas))
        : Number(d.amount ?? 0),
    remainingAmount: fromHalalas(Number(d.remaining_halalas_snapshot ?? 0)),
    paymentMethod: d.payment_method ?? 'نقدي',
    date: String(d.date ?? ''),
    status: d.status ?? 'مكتمل',
    notes: d.notes ?? '',
  }));

  const expenses: Expense[] = (collections.expenses ?? []).map((d) => ({
    id: String(d.id),
    operationNumber: String(d.operation_number ?? d.operationNumber ?? ''),
    year: Number(d.year ?? 0),
    title: String(d.title ?? ''),
    reason: String(d.reason ?? ''),
    category: d.category ?? 'أخرى',
    amount:
      d.amount_halalas !== undefined
        ? fromHalalas(Number(d.amount_halalas))
        : Number(d.amount ?? 0),
    balanceBefore: fromHalalas(Number(d.balance_before_halalas ?? 0)),
    balanceAfter: fromHalalas(Number(d.balance_after_halalas ?? 0)),
    date: String(d.date ?? ''),
    recordedBy: String(d.recorded_by ?? d.recordedBy ?? ''),
    notes: d.notes ?? '',
    status: d.is_reversed || d.status === 'معكوس' ? 'معكوس' : 'نشط',
    isReversed: Boolean(d.is_reversed) || d.status === 'معكوس',
  }));

  const cashTransactions: CashTransaction[] = (collections.cash_transactions ?? []).map((d) => {
    const amountH =
      d.amount_halalas !== undefined
        ? Number(d.amount_halalas)
        : d.amountHalalas !== undefined
          ? Number(d.amountHalalas)
          : toHalalas(Number(d.amount ?? 0));
    return {
      id: String(d.id),
      direction: d.direction === 'expense' ? 'expense' : 'income',
      category: d.category ?? 'adjustment',
      amount: fromHalalas(amountH),
      amountHalalas: amountH,
      date: String(d.date ?? ''),
      year: Number(d.year ?? 0),
      sourceType: d.source_type ?? d.sourceType ?? 'adjustment',
      sourceId: String(d.source_id ?? d.sourceId ?? ''),
      entryType: d.entry_type ?? d.entryType ?? 'entry',
      idempotencyKey: String(d.idempotency_key ?? d.idempotencyKey ?? d.id),
      createdAt: d.created_at ?? d.createdAt ?? '',
    };
  });

  const marriageAids: MarriageAid[] = (collections.marriage_aids ?? []).map((d) => ({
    id: String(d.id),
    memberId: String(d.member_id ?? ''),
    memberName: String(d.member_name ?? ''),
    nationalId: String(d.national_id ?? ''),
    birthDate: String(d.birth_date ?? d.birthDate ?? ''),
    amount: fromHalalas(Number(d.amount_halalas ?? 0)),
    disbursedAmount:
      d.disbursed_amount_halalas !== undefined
        ? fromHalalas(Number(d.disbursed_amount_halalas))
        : Number(d.disbursedAmount ?? 0),
    dueDate: String(d.due_date ?? ''),
    disbursementDate: String(d.disbursement_date ?? '—'),
    status: d.status ?? 'قيد المراجعة',
    notes: d.notes ?? '',
  }));

  const marriageAidDisbursements: MarriageAidDisbursement[] = (
    collections.marriage_aid_disbursements ?? []
  ).map((d) => ({
    id: String(d.id),
    voucherNumber: String(d.voucher_number ?? ''),
    aidId: String(d.aid_id ?? ''),
    memberId: String(d.member_id ?? ''),
    memberNameSnapshot: String(d.member_name_snapshot ?? ''),
    amount: fromHalalas(Number(d.amount_halalas ?? 0)),
    amountHalalas: Number(d.amount_halalas ?? 0),
    disbursementDate: String(d.disbursement_date ?? ''),
    paymentMethod: d.payment_method ?? 'تحويل بنكي',
    notes: d.notes ?? '',
    entryType: d.entry_type === 'reversal' ? 'reversal' : 'disbursement',
    isReversed: Boolean(d.is_reversed),
    idempotencyKey: String(d.idempotency_key ?? d.id),
  }));

  return computeUnifiedFundBalance({
    payments,
    expenses,
    cashTransactions,
    marriageAids,
    marriageAidDisbursements,
  });
}

function deepEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return a === b;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    return a.every((val, idx) => deepEqual(val, b[idx]));
  }
  const keysA = Object.keys(a).filter((k) => k !== 'id');
  const keysB = Object.keys(b).filter((k) => k !== 'id');
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => deepEqual(a[key], b[key]));
}

export function generateRestorePreview(
  backup: BackupData,
  currentData: Record<string, any[]>,
  options: RestoreOptions
): RestorePreview {
  const targetCollections = options.collections?.length
    ? options.collections
    : BACKUP_COLLECTIONS;

  const collectionsPreview: RestorePreview['collections'] = [];
  let totalToAdd = 0;
  let totalToUpdate = 0;
  let totalToDelete = 0;
  const warnings: string[] = [];

  for (const colName of targetCollections) {
    const backupDocs = backup.collections[colName] || [];
    const currentDocs = currentData[colName] || [];
    const isImmutable = IMMUTABLE_LEDGER_COLLECTIONS.has(colName);
    const isNonDeletable = NON_DELETABLE_COLLECTIONS.has(colName);

    const backupMap = new Map(backupDocs.map((d) => [String(d.id), normalizeForComparison(d)]));
    const currentMap = new Map(currentDocs.map((d) => [String(d.id), normalizeForComparison(d)]));

    let toAdd = 0;
    let toUpdate = 0;
    let toDelete = 0;
    const conflicts: Array<{ id: string; field: string; current: any; backup: any }> = [];

    for (const [id, backupDoc] of backupMap) {
      const currentDoc = currentMap.get(id);
      if (!currentDoc) {
        toAdd++;
      } else if (!deepEqual(currentDoc, backupDoc)) {
        if (!isImmutable && options.mode !== 'missing-only') {
          toUpdate++;
        }
        for (const key of Object.keys(backupDoc ?? {})) {
          if (key === 'id') continue;
          if (!deepEqual(currentDoc[key], backupDoc?.[key])) {
            conflicts.push({ id, field: key, current: currentDoc[key], backup: backupDoc?.[key] });
          }
        }
      }
    }

    if (options.mode === 'full-snapshot' && !isNonDeletable) {
      for (const [id] of currentMap) {
        if (!backupMap.has(id)) {
          toDelete++;
        }
      }
    }

    if (isImmutable && conflicts.length > 0) {
      warnings.push(
        `المجموعة "${colName}" سجل مالي/رقابي غير قابل للتعديل: سيتم إضافة المفقود فقط وتجاوز تعديل السجلات الموجودة (${conflicts.length} اختلاف).`
      );
    }

    if (options.mode === 'full-snapshot' && toDelete > 0) {
      warnings.push(`المجموعة "${colName}": سيتم حذف ${toDelete} مستند غير موجود في النسخة الاحتياطية.`);
    }

    if (!isImmutable && conflicts.length > 0) {
      warnings.push(`المجموعة "${colName}": ${conflicts.length} تعارض في الحقول.`);
    }

    collectionsPreview.push({
      name: colName,
      backupCount: backupDocs.length,
      currentCount: currentDocs.length,
      toAdd,
      toUpdate,
      toDelete,
      conflicts,
    });

    totalToAdd += toAdd;
    totalToUpdate += toUpdate;
    totalToDelete += toDelete;
  }

  if (options.mode === 'full-snapshot' && !options.confirmFullSnapshot) {
    warnings.unshift('وضع اللقطة الكاملة يتطلب تأكيداً صريحاً قبل التنفيذ لأنه يحذف السجلات الإضافية.');
  }

  return {
    collections: collectionsPreview,
    totalToAdd,
    totalToUpdate,
    totalToDelete,
    warnings,
  };
}

export async function restoreBackup(
  backup: BackupData,
  options: RestoreOptions,
  deps?: { adapter?: BackupFirestoreAdapter }
): Promise<RestoreResult> {
  const adapter = deps?.adapter ?? createRealFirestoreAdapter();
  const targetCollections = options.collections?.length
    ? options.collections
    : BACKUP_COLLECTIONS;

  const actor = options.actor !== undefined ? options.actor : getCurrentActor();
  const effectiveActorUid = options.actorUid ?? auth.currentUser?.uid ?? actor?.id ?? '';
  const effectiveActorName = options.actorName ?? actor?.name ?? 'مدير الصندوق';

  // Enforce Fund Manager RBAC in the service layer (not UI only)
  try {
    enforceBackupAuthorization(Boolean(deps?.adapter), options.actor);
  } catch (authErr) {
    return {
      success: false,
      restored: 0,
      updated: 0,
      skipped: 0,
      deleted: 0,
      rolledBack: false,
      warnings: [],
      errors: [authErr instanceof Error ? authErr.message : 'ليس لديك صلاحية لاستعادة النسخ الاحتياطية.'],
      details: [],
    };
  }

  const result: RestoreResult = {
    success: false,
    restored: 0,
    updated: 0,
    skipped: 0,
    deleted: 0,
    rolledBack: false,
    warnings: [],
    errors: [],
    details: [],
  };

  if (options.mode === 'full-snapshot' && !options.confirmFullSnapshot) {
    result.errors.push('يجب تأكيد وضع الاستعادة الكاملة صراحة قبل التنفيذ.');
    return result;
  }

  // 1. Verify full-payload integrity hash
  try {
    if (!backup.manifest?.integrityHash) {
      throw new Error('النسخة الاحتياطية تفتقر إلى بصمة التحقق SHA-256.');
    }
    const computedHash = await computeBackupPayloadHash(backup.manifest, backup.collections);
    const legacyHash = await generateIntegrityHash(
      JSON.stringify({ ...backup.manifest, integrityHash: '' })
    );
    if (computedHash !== backup.manifest.integrityHash && legacyHash !== backup.manifest.integrityHash) {
      throw new Error('فشل التحقق من سلامة النسخة الاحتياطية قبل التنفيذ.');
    }
  } catch (err) {
    result.errors.push(err instanceof Error ? err.message : 'فشل التحقق من سلامة الملف.');
    return result;
  }

  // 2. Compatibility & Referential integrity validation
  if (!options.skipCompatibilityCheck) {
    const compat = checkBackupCompatibility(backup);
    if (!compat.compatible) {
      result.errors.push(...compat.errors);
      return result;
    }
    result.warnings.push(...compat.warnings);
  }

  const refCheck = validateBackupReferentialIntegrity(backup);
  if (!refCheck.valid) {
    result.errors.push(...refCheck.errors);
    return result;
  }
  result.warnings.push(...refCheck.warnings);

  // 3. Mandatory pre-restore safety snapshot before any mutation
  const preRestoreSnapshot = await createBackup(
    backup.manifest.projectName || APP_SYSTEM_INFO.projectNameAr,
    backup.manifest.projectId || firebaseConfig.projectId,
    {
      adapter,
      recordAudit: false,
      actorUid: effectiveActorUid,
      actorName: effectiveActorName,
    }
  );
  result.safetySnapshot = preRestoreSnapshot;
  result.safetySnapshotManifest = preRestoreSnapshot.manifest;

  // Read unstripped system_users internally (never included in exported safetySnapshot) so updates/rollback preserve password_hash & revocation timestamps
  const rawLiveUsers = targetCollections.includes('system_users')
    ? await adapter.listCollection('system_users')
    : [];
  const rawLiveUsersMap = new Map(rawLiveUsers.map((u) => [String(u.id), u]));

  const preBalance = mapRawDocsToBalanceInput(preRestoreSnapshot.collections);

  // Build simulated expected post-restore collection map for exact balance verification
  const expectedCollections: Record<string, any[]> = {};
  for (const colName of BACKUP_COLLECTIONS) {
    expectedCollections[colName] = [...(preRestoreSnapshot.collections[colName] ?? [])];
  }

  // 4. Plan forward write operations & exact rollback inverse operations
  const forwardOps: BackupWriteOperation[] = [];
  const rollbackOps: BackupWriteOperation[] = [];
  let skippedCrossUidAudit = 0;

  for (const colName of targetCollections) {
    const backupDocs = backup.collections[colName] || [];
    const currentDocs = preRestoreSnapshot.collections[colName] || [];
    const isImmutable = IMMUTABLE_LEDGER_COLLECTIONS.has(colName);
    const isNonDeletable = NON_DELETABLE_COLLECTIONS.has(colName);

    const currentMap = new Map(currentDocs.map((d) => [String(d.id), d]));
    const backupMap = new Map(backupDocs.map((d) => [String(d.id), d]));
    const expectedMap = new Map(currentDocs.map((d) => [String(d.id), d]));

    for (const rawBackupDoc of backupDocs) {
      const docId = String(rawBackupDoc.id || '').trim();
      if (!docId) {
        result.skipped++;
        continue;
      }

      if (colName === 'audit_logs' && effectiveActorUid) {
        const docActorUid = String(rawBackupDoc.performedByUid ?? '');
        if (docActorUid && docActorUid !== effectiveActorUid) {
          skippedCrossUidAudit++;
          result.skipped++;
          continue;
        }
      }

      const existing = currentMap.get(docId);
      if (!existing) {
        if (colName === 'system_users') {
          result.skipped++;
          result.warnings.push(`تخطي إنشاء المستخدم ${docId}: إنشاء حسابات المصادقة يتم من شاشة المستخدمين.`);
          continue;
        }
        forwardOps.push({
          collection: colName,
          docId,
          type: 'set',
          data: rawBackupDoc,
        });
        if (!isNonDeletable) {
          rollbackOps.push({
            collection: colName,
            docId,
            type: 'delete',
          });
        }
        expectedMap.set(docId, rawBackupDoc);
        result.restored++;
        result.details.push(`إضافة: ${colName}/${docId}`);
      } else {
        const normalizedCurrent = normalizeForComparison(existing);
        const normalizedBackup = normalizeForComparison(rawBackupDoc);
        const hasChanges = !deepEqual(normalizedCurrent, normalizedBackup);

        if (!hasChanges) {
          result.skipped++;
          continue;
        }

        if (isImmutable || options.mode === 'missing-only') {
          result.skipped++;
          continue;
        }

        if (colName === 'system_users') {
          // Never erase or downgrade existing system_users credential fields or caller permissions
          if (docId === effectiveActorUid) {
            result.skipped++;
            result.warnings.push('تم حماية حساب مدير الصندوق النشط حالياً من التعديل التلقائي.');
            continue;
          }
          const rawExistingUser = rawLiveUsersMap.get(docId) ?? existing;
          const safeUserMerge: Record<string, any> = {
            ...rawExistingUser,
            ...rawBackupDoc,
          };
          if (rawExistingUser.password_hash !== undefined) {
            safeUserMerge.password_hash = rawExistingUser.password_hash;
          }
          if (rawExistingUser.sessions_revoked_at !== undefined) {
            safeUserMerge.sessions_revoked_at = rawExistingUser.sessions_revoked_at;
          }
          forwardOps.push({
            collection: colName,
            docId,
            type: 'set',
            data: safeUserMerge,
          });
          rollbackOps.push({
            collection: colName,
            docId,
            type: 'set',
            data: rawExistingUser,
          });
          expectedMap.set(docId, safeUserMerge);
          result.updated++;
          result.details.push(`تحديث: ${colName}/${docId}`);
        } else {
          forwardOps.push({
            collection: colName,
            docId,
            type: 'set',
            data: rawBackupDoc,
          });
          rollbackOps.push({
            collection: colName,
            docId,
            type: 'set',
            data: existing,
          });
          expectedMap.set(docId, rawBackupDoc);
          result.updated++;
          result.details.push(`تحديث: ${colName}/${docId}`);
        }
      }
    }

    if (options.mode === 'full-snapshot' && !isNonDeletable) {
      for (const [docId, existingDoc] of currentMap) {
        if (!backupMap.has(docId)) {
          forwardOps.push({
            collection: colName,
            docId,
            type: 'delete',
          });
          rollbackOps.push({
            collection: colName,
            docId,
            type: 'set',
            data: existingDoc,
          });
          expectedMap.delete(docId);
          result.deleted++;
          result.details.push(`حذف: ${colName}/${docId}`);
        }
      }
    }

    expectedCollections[colName] = Array.from(expectedMap.values());
  }

  if (skippedCrossUidAudit > 0) {
    result.warnings.push(
      `تم تخطي ${skippedCrossUidAudit} سجل في audit_logs لارتباطها بمعرف مستخدم مختلف وفق قواعد الحماية.`
    );
  }

  // 5. Execute chunked writes with automatic rollback on any failure
  try {
    await adapter.commitOperationsChunked(forwardOps, { chunkSize: DEFAULT_BATCH_CHUNK_SIZE });
  } catch (commitError) {
    const errMsg = commitError instanceof Error ? commitError.message : 'فشل تنفيذ دفعات الاستعادة';
    result.errors.push(errMsg);
    try {
      const reversedRollbackOps = [...rollbackOps].reverse();
      await adapter.commitOperationsChunked(reversedRollbackOps, { chunkSize: DEFAULT_BATCH_CHUNK_SIZE });
      result.rolledBack = true;
      result.rollbackDetails = [
        `تم التراجع التلقائي واستعادة الحالة السابقة (${reversedRollbackOps.length} عملية عكسية).`,
      ];
    } catch (rollbackErr) {
      const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : 'فشل التراجع التلقائي';
      result.errors.push(`فشل التراجع التلقائي: ${rbMsg}`);
    }

    if (adapter.logAuditAction) {
      await adapter
        .logAuditAction({
          action: 'restore_rolled_back',
          section: 'backup',
          performedByUid: effectiveActorUid || 'system',
          performedByName: effectiveActorName,
          performedByRole: actor?.role ?? 'مدير الصندوق',
          targetEntityType: 'backup',
          targetEntityId: backup.manifest.integrityHash.slice(0, 16),
          description: `فشل استعادة النسخة الاحتياطية وتم التراجع: ${errMsg}`,
          status: 'failure',
          details: {
            mode: options.mode,
            rolledBack: result.rolledBack,
            error: errMsg,
          },
        })
        .catch(() => {});
    }

    return result;
  }

  // 6. Post-restore counts and financial balance verification
  const postSnapshot = await createBackup(
    backup.manifest.projectName || APP_SYSTEM_INFO.projectNameAr,
    backup.manifest.projectId || firebaseConfig.projectId,
    {
      adapter,
      recordAudit: false,
      actorUid: effectiveActorUid,
      actorName: effectiveActorName,
    }
  );
  const postRestoreCounts: Record<string, number> = {};
  for (const colName of targetCollections) {
    postRestoreCounts[colName] = (postSnapshot.collections[colName] ?? []).length;
  }
  result.postRestoreCounts = postRestoreCounts;

  const expectedBalance = mapRawDocsToBalanceInput(expectedCollections);
  const postBalance = mapRawDocsToBalanceInput(postSnapshot.collections);
  const deltaHalalas =
    postBalance.currentBalanceHalalas - expectedBalance.currentBalanceHalalas;
  result.balanceVerification = {
    verified: deltaHalalas === 0,
    preRestoreBalanceHalalas: preBalance.currentBalanceHalalas,
    expectedPostBalanceHalalas: expectedBalance.currentBalanceHalalas,
    actualPostRestoreBalanceHalalas: postBalance.currentBalanceHalalas,
    deltaHalalas,
    preRestoreBalance: preBalance.currentBalance,
    actualPostRestoreBalance: postBalance.currentBalance,
  };

  if (deltaHalalas !== 0) {
    result.warnings.push(
      `تحذير مطابقة الرصيد: الفارق بعد الاستعادة ${fromHalalas(deltaHalalas)} ر.س.`
    );
  }

  result.success = true;

  if (adapter.logAuditAction) {
    await adapter
      .logAuditAction({
        action: 'restore_executed',
        section: 'backup',
        performedByUid: effectiveActorUid || 'system',
        performedByName: effectiveActorName,
        performedByRole: actor?.role ?? 'مدير الصندوق',
        targetEntityType: 'backup',
        targetEntityId: backup.manifest.integrityHash.slice(0, 16),
        description: `استعادة نسخة احتياطية (${options.mode}): إضافة ${result.restored}، تحديث ${result.updated}، حذف ${result.deleted}`,
        previousValues: {
          preRestoreBalance: preBalance.currentBalance,
          preRestoreTotalDocs: preRestoreSnapshot.manifest.totalDocuments,
        },
        newValues: {
          postRestoreBalance: postBalance.currentBalance,
          restored: result.restored,
          updated: result.updated,
          deleted: result.deleted,
          balanceVerified: result.balanceVerification.verified,
        },
        status: 'success',
        details: {
          mode: options.mode,
          targetCollections,
          restored: result.restored,
          updated: result.updated,
          skipped: result.skipped,
          deleted: result.deleted,
          balanceVerified: result.balanceVerification.verified,
          postRestoreCounts,
        },
      })
      .catch(() => {});
  }

  return result;
}
