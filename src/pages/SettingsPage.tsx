import React, { useEffect, useState, useRef, useMemo } from 'react';
import {
  Building2,
  CalendarCog,
  Lock,
  Bell,
  Save,
  Layers,
  ShieldCheck,
  AlertCircle,
  Loader2,
  Database,
  Download,
  Upload,
  Eye,
  EyeOff,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Trash2,
  Plus,
  Edit2,
  Shield,
  KeySquare,
  Share2,
  LogOut,
  FileClock,
  Info,
  Globe,
  Clock,
  Users,
  AlertTriangle,
} from 'lucide-react';
import {
  Due,
  FundSettings,
  Group,
  PageId,
  SystemUser,
  YearConfig,
  UserRole,
  CustomPermission,
  DateDisplayFormat,
} from '../types';
import { PageHeader, Modal, ConfirmModal, LogoMark, StatusIndicator } from '../components/ui/SharedUI';
import {
  APP_SYSTEM_INFO,
  formatCurrency,
  formatDisplayDate,
  getDefaultActiveYear,
  toHalalas,
} from '../utils/formatters';
import { previewYearConfigImpact, YearConfigImpactPreview } from '../utils/financialYears';
import { useAuth } from '../contexts/AuthContext';
import { firestoreService } from '../services/firestore';
import { firebaseConfig } from '../config/firebase';
import {
  createBackup,
  createEncryptedBackupFile,
  verifyAndDecryptBackup,
  checkBackupCompatibility,
  validateBackupReferentialIntegrity,
  generateRestorePreview,
  restoreBackup,
  RestoreOptions,
  RestorePreview,
  RestoreResult,
  BACKUP_COLLECTIONS,
  BackupCollection,
  BackupData,
  BackupCompatibilityResult,
  ReferentialIntegrityResult,
  IMMUTABLE_LEDGER_COLLECTIONS,
  isBackupEncryptionSupported,
} from '../services/backup';
import { customPermissionsService, SYSTEM_PERMISSIONS } from '../services/customPermissions';
import {
  GeneratedExportFile,
  saveExportedFileToDevice,
  shareExportedFile,
} from '../utils/exportReports';

const BACKUP_HISTORY_STORAGE_KEY = 'supervision_fund_backup_history_v1';

interface BackupHistoryEntry {
  id: string;
  createdAtIso: string;
  filename: string;
  sizeBytes: number;
  totalDocuments: number;
  collectionsCount: number;
  integrityHashShort: string;
  schemaVersion: string;
}

function loadBackupHistory(): BackupHistoryEntry[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(BACKUP_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 10) : [];
  } catch {
    return [];
  }
}

function saveBackupHistory(entries: BackupHistoryEntry[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(BACKUP_HISTORY_STORAGE_KEY, JSON.stringify(entries.slice(0, 10)));
  } catch {
    // Ignore storage quota errors
  }
}

const ALL_ROLES: UserRole[] = ['مدير الصندوق', 'رئيس المجموعة', 'مسؤول القطات'];

const COLLECTION_AR_LABELS: Record<BackupCollection, string> = {
  fund_settings: 'إعدادات النظام',
  groups: 'المجموعات',
  year_configs: 'السنوات المالية',
  members: 'الأعضاء',
  member_directory: 'دليل الأعضاء للقطات',
  system_users: 'حسابات المستخدمين',
  member_subscriptions: 'اشتراكات الأعضاء',
  dues: 'المستحقات',
  payments: 'المدفوعات',
  cash_transactions: 'دفتر النقدية',
  financial_transactions: 'الحركات المالية',
  qittat: 'القطات',
  qitta_payments: 'دفعات القطات',
  qitta_transactions: 'سجل حركات القطات',
  marriage_aids: 'معونات الزواج',
  marriage_aid_disbursements: 'سندات صرف المعونة',
  marriage_aid_transactions: 'حركات معونة الزواج',
  expenses: 'المصروفات',
  audit_logs: 'سجل التدقيق',
  counters: 'عدادات الترقيم',
  custom_permissions: 'الصلاحيات المخصصة',
};

export function SettingsPage({
  settings,
  yearConfigs,
  dues = [],
  groups,
  users,
  currentUser,
  onSaveSettings,
  onUpdateYearConfig,
  onUpdateYearConfigSafe,
  onSyncMemberDirectory,
  onRefreshAllData,
  onLogout,
  onNavigate,
  onNotify,
}: {
  settings: FundSettings;
  yearConfigs: YearConfig[];
  dues?: Due[];
  groups: Group[];
  users: SystemUser[];
  currentUser: SystemUser;
  onSaveSettings: (next: FundSettings, reason?: string) => Promise<void> | void;
  onUpdateYearConfig: (cfg: YearConfig) => void;
  onUpdateYearConfigSafe?: (
    cfg: YearConfig,
    options?: { applyToUnpaidDues?: boolean; reason?: string }
  ) => Promise<{ ok: boolean; error?: string; updatedUnpaidDues?: number; protectedDues?: number }>;
  onSyncMemberDirectory?: () => Promise<{ synced: number; removed: number; skipped: number; total: number }>;
  onRefreshAllData?: () => Promise<void>;
  onLogout?: () => void;
  onNavigate: (page: PageId) => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'warning') => void;
}) {
  const { changePassword, user: authUser } = useAuth();
  const [form, setForm] = useState<FundSettings>(settings);
  const [selectedYear, setSelectedYear] = useState<number>(() =>
    getDefaultActiveYear(yearConfigs)
  );
  const hasPickedYearRef = useRef(false);

  // Sensitive settings change confirmation modal
  const [pendingSensitiveSettings, setPendingSensitiveSettings] = useState<{
    next: FundSettings;
    changedLabels: string[];
  } | null>(null);
  const [sensitiveChangeReason, setSensitiveChangeReason] = useState('');
  const [isSavingSettings, setIsSavingSettings] = useState(false);

  useEffect(() => {
    if (yearConfigs.length === 0) return;
    if (!hasPickedYearRef.current || !yearConfigs.some((y) => y.year === selectedYear)) {
      setSelectedYear(getDefaultActiveYear(yearConfigs));
    }
  }, [yearConfigs, selectedYear]);

  const activeYearCfg =
    yearConfigs.find((y) => y.year === selectedYear) ?? yearConfigs[0];
  const [foundingFee, setFoundingFee] = useState(activeYearCfg?.foundingFee ?? 0);
  const [monthlyFee, setMonthlyFee] = useState(activeYearCfg?.monthlyFee ?? 0);
  const [monthsCount, setMonthsCount] = useState(activeYearCfg?.monthsCount ?? 12);

  // Track if user is actively editing fees to prevent prop-sync conflicts
  const isEditingFeesRef = useRef(false);
  const [feeImpactConfirm, setFeeImpactConfirm] = useState<{
    nextConfig: YearConfig;
    impact: YearConfigImpactPreview;
  } | null>(null);
  const [applyToUnpaidDues, setApplyToUnpaidDues] = useState(false);
  const [feeChangeReason, setFeeChangeReason] = useState('');
  const [feeChangeError, setFeeChangeError] = useState('');

  // Own password state
  const [currentPass, setCurrentPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [passError, setPassError] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  // Backup state
  const [backupPassword, setBackupPassword] = useState('');
  const [backupConfirmPassword, setBackupConfirmPassword] = useState('');
  const [backupPasswordVisible, setBackupPasswordVisible] = useState(false);
  const [isCreatingBackup, setIsCreatingBackup] = useState(false);
  const [backupError, setBackupError] = useState('');
  const [lastBackupFile, setLastBackupFile] = useState<GeneratedExportFile | null>(null);
  const [backupHistory, setBackupHistory] = useState<BackupHistoryEntry[]>(() => loadBackupHistory());

  // Manager profile display name edit
  const [profileName, setProfileName] = useState(currentUser.name);
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  // Restore state
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restorePassword, setRestorePassword] = useState('');
  const [restorePasswordVisible, setRestorePasswordVisible] = useState(false);
  const [isVerifyingRestore, setIsVerifyingRestore] = useState(false);
  const [verifiedBackupData, setVerifiedBackupData] = useState<BackupData | null>(null);
  const [compatibilityReport, setCompatibilityReport] = useState<BackupCompatibilityResult | null>(null);
  const [referentialReport, setReferentialReport] = useState<ReferentialIntegrityResult | null>(null);
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null);
  const [restoreMode, setRestoreMode] = useState<RestoreOptions['mode']>('missing-only');
  const [isRestoring, setIsRestoring] = useState(false);
  const [restoreResult, setRestoreResult] = useState<RestoreResult | null>(null);
  const [restoreError, setRestoreError] = useState('');
  const [showRestoreConfirm, setShowRestoreConfirm] = useState(false);
  const [selectedCollections, setSelectedCollections] = useState<BackupCollection[]>([]);
  const [safetyBackupDownloaded, setSafetyBackupDownloaded] = useState(false);
  const [allowCrossProjectOverride, setAllowCrossProjectOverride] = useState(false);

  const encryptionSupported = useMemo(() => isBackupEncryptionSupported(), []);

  // Custom Permissions state
  const [customPermissions, setCustomPermissions] = useState<CustomPermission[]>([]);
  const [customPermsLoading, setCustomPermsLoading] = useState(false);
  const [showCustomPermModal, setShowCustomPermModal] = useState(false);
  const [editingCustomPerm, setEditingCustomPerm] = useState<CustomPermission | null>(null);
  const [customPermName, setCustomPermName] = useState('');
  const [customPermKey, setCustomPermKey] = useState('');
  const [customPermDesc, setCustomPermDesc] = useState('');
  const [customPermRoles, setCustomPermRoles] = useState<UserRole[]>([]);
  const [customPermError, setCustomPermError] = useState('');
  const [deletePermTarget, setDeletePermTarget] = useState<CustomPermission | null>(null);
  const [isDeletingPerm, setIsDeletingPerm] = useState(false);

  const prevSettingsRef = useRef<string>(JSON.stringify(settings));
  const [isSavingFees, setIsSavingFees] = useState(false);
  const [isSyncingDirectory, setIsSyncingDirectory] = useState(false);
  const [lastDirectorySync, setLastDirectorySync] = useState<{
    synced: number;
    removed: number;
    skipped: number;
    total: number;
  } | null>(null);

  const dateFormatActive = form.dateFormat ?? 'YYYY-MM-DD';

  useEffect(() => {
    loadCustomPermissions();
  }, []);

  const loadCustomPermissions = async () => {
    try {
      setCustomPermsLoading(true);
      const perms = await customPermissionsService.list();
      setCustomPermissions(perms);
    } catch (error) {
      console.error('Failed to load custom permissions:', error);
      onNotify('فشل تحميل الصلاحيات المخصصة', 'warning');
    } finally {
      setCustomPermsLoading(false);
    }
  };

  useEffect(() => {
    if (isEditingFeesRef.current) return;
    const found = yearConfigs.find((y) => y.year === selectedYear) ?? yearConfigs[0];
    if (found) {
      setFoundingFee(found.foundingFee);
      setMonthlyFee(found.monthlyFee);
      setMonthsCount(found.monthsCount ?? 12);
    }
  }, [selectedYear, yearConfigs]);

  useEffect(() => {
    const current = JSON.stringify(settings);
    if (current !== prevSettingsRef.current) {
      prevSettingsRef.current = current;
      setForm(settings);
    }
  }, [settings]);

  const handleSyncMemberDirectory = async () => {
    if (isSyncingDirectory) return;
    setIsSyncingDirectory(true);
    try {
      const res = onSyncMemberDirectory
        ? await onSyncMemberDirectory()
        : await firestoreService.syncMemberDirectoryFromMembers();
      setLastDirectorySync(res);
      if (res.synced === 0 && res.removed === 0) {
        onNotify(`دليل الأعضاء للقطات متطابق بالفعل (${res.total} عضو).`, 'info');
      } else {
        onNotify(
          `تمت مزامنة دليل الأعضاء للقطات بنجاح (تحديث/إضافة: ${res.synced}، إزالة: ${res.removed}).`,
          'success'
        );
      }
    } catch (error) {
      onNotify(
        `فشلت المزامنة: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`,
        'warning'
      );
    } finally {
      setIsSyncingDirectory(false);
    }
  };

  const handleYearSelect = (yr: number) => {
    hasPickedYearRef.current = true;
    isEditingFeesRef.current = false;
    setSelectedYear(yr);
  };

  const buildNormalizedSettingsPayload = (draft: FundSettings): FundSettings => ({
    ...draft,
    fundName: draft.fundName.trim(),
    subName: draft.subName.trim(),
    englishName: (draft.englishName ?? APP_SYSTEM_INFO.englishName).trim() || APP_SYSTEM_INFO.englishName,
    currency: APP_SYSTEM_INFO.currencySymbol,
    city: draft.city.trim(),
    dateFormat: draft.dateFormat ?? 'YYYY-MM-DD',
    calendarType: 'gregorian',
    timezone: APP_SYSTEM_INFO.timezone,
  });

  const handleGeneralSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.fundName.trim() || !form.subName.trim()) {
      onNotify('يرجى تعبئة اسم الصندوق والاسم الفرعي.', 'warning');
      return;
    }

    const next = buildNormalizedSettingsPayload(form);
    const changedLabels: string[] = [];
    if (next.fundName !== settings.fundName) changedLabels.push('اسم الصندوق');
    if (next.subName !== settings.subName) changedLabels.push('الاسم الفرعي');
    if ((next.englishName ?? APP_SYSTEM_INFO.englishName) !== (settings.englishName ?? APP_SYSTEM_INFO.englishName)) {
      changedLabels.push('الاسم الإنجليزي');
    }
    if ((next.dateFormat ?? 'YYYY-MM-DD') !== (settings.dateFormat ?? 'YYYY-MM-DD')) {
      changedLabels.push('صيغة عرض التاريخ');
    }

    if (changedLabels.length > 0) {
      setSensitiveChangeReason('');
      setPendingSensitiveSettings({ next, changedLabels });
      return;
    }

    setIsSavingSettings(true);
    try {
      await onSaveSettings(next);
    } finally {
      setIsSavingSettings(false);
    }
  };

  const handleConfirmSensitiveSettingsSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingSensitiveSettings || isSavingSettings) return;
    setIsSavingSettings(true);
    try {
      await onSaveSettings(pendingSensitiveSettings.next, sensitiveChangeReason.trim() || undefined);
      setPendingSensitiveSettings(null);
      setSensitiveChangeReason('');
    } finally {
      setIsSavingSettings(false);
    }
  };

  const handleDateFormatSelect = (nextFormat: DateDisplayFormat) => {
    const next = buildNormalizedSettingsPayload({ ...form, dateFormat: nextFormat });
    setForm(next);
    setSensitiveChangeReason('');
    setPendingSensitiveSettings({
      next,
      changedLabels: [`صيغة عرض التاريخ (${nextFormat})`],
    });
  };

  const handleFeesSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !Number.isFinite(foundingFee) ||
      !Number.isFinite(monthlyFee) ||
      foundingFee < 0 ||
      monthlyFee < 0
    ) {
      onNotify('يرجى إدخال قيم صحيحة للرسوم (صفر فأكثر).', 'warning');
      return;
    }
    if (toHalalas(foundingFee) === 0 && toHalalas(monthlyFee) === 0) {
      onNotify('يجب أن تكون رسوم التأسيس أو الاشتراك الشهري أكبر من صفر.', 'warning');
      return;
    }
    if (!Number.isInteger(monthsCount) || monthsCount < 1 || monthsCount > 12) {
      onNotify('عدد الأشهر غير صحيح (يجب أن يكون بين 1 و 12).', 'warning');
      return;
    }
    const existingCfg = yearConfigs.find((y) => y.year === selectedYear);
    if (!existingCfg) {
      onNotify('السنة المالية المحددة غير موجودة.', 'warning');
      return;
    }

    const nextCfg: YearConfig = {
      ...existingCfg,
      year: selectedYear,
      foundingFee,
      monthlyFee,
      monthsCount,
    };

    const yearDues = dues.filter((d) => d.year === selectedYear);
    if (yearDues.length > 0 && onUpdateYearConfigSafe) {
      const impact = previewYearConfigImpact({
        currentConfig: existingCfg,
        nextConfig: nextCfg,
        yearDues,
      });
      setApplyToUnpaidDues(false);
      setFeeChangeReason('');
      setFeeChangeError('');
      setFeeImpactConfirm({ nextConfig: nextCfg, impact });
      return;
    }

    setIsSavingFees(true);
    try {
      if (onUpdateYearConfigSafe) {
        await onUpdateYearConfigSafe(nextCfg, { applyToUnpaidDues: false });
      } else {
        await onUpdateYearConfig(nextCfg);
      }
    } finally {
      setIsSavingFees(false);
    }
  };

  const handleConfirmSafeFeeUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!feeImpactConfirm || !onUpdateYearConfigSafe || isSavingFees) return;
    if (applyToUnpaidDues && feeImpactConfirm.impact.unpaidDuesCount > 0 && !feeChangeReason.trim()) {
      setFeeChangeError('يرجى كتابة سبب تعديل الرسوم عند تطبيقه على المستحقات غير المسددة.');
      return;
    }

    setIsSavingFees(true);
    setFeeChangeError('');
    try {
      const res = await onUpdateYearConfigSafe(feeImpactConfirm.nextConfig, {
        applyToUnpaidDues,
        reason: feeChangeReason.trim(),
      });
      if (!res.ok) {
        setFeeChangeError(res.error ?? 'فشل حفظ تعديلات الرسوم.');
        return;
      }
      setFeeImpactConfirm(null);
    } finally {
      setIsSavingFees(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassError('');
    if (!currentPass.trim()) {
      setPassError('يرجى إدخال كلمة المرور الحالية.');
      return;
    }
    if (newPass.trim().length < 8) {
      setPassError('يجب أن تكون كلمة المرور الجديدة 8 خانات على الأقل.');
      return;
    }
    if (newPass !== confirmPass) {
      setPassError('كلمة المرور الجديدة وتأكيدها غير متطابقين.');
      return;
    }

    setIsChangingPassword(true);
    try {
      const result = await changePassword(currentPass, newPass);
      if (result.success) {
        setCurrentPass('');
        setNewPass('');
        setConfirmPass('');
        onNotify(result.message, 'success');
      } else {
        setPassError(result.message);
      }
    } catch {
      setPassError('حدث خطأ غير متوقع. يرجى المحاولة مرة أخرى.');
    } finally {
      setIsChangingPassword(false);
    }
  };

  // Backup/Restore helpers
  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 بايت';
    const k = 1024;
    const sizes = ['بايت', 'كـب', 'مـب', 'جـب'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
  };

  const handleCreateBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    setBackupError('');
    if (!backupPassword.trim()) {
      setBackupError('يرجى إدخال كلمة مرور للنسخة الاحتياطية.');
      return;
    }
    if (backupPassword !== backupConfirmPassword) {
      setBackupError('كلمة المرور وتأكيدها غير متطابقين.');
      return;
    }
    if (backupPassword.length < 8) {
      setBackupError('كلمة المرور يجب أن تكون 8 خانات على الأقل للأمان.');
      return;
    }

    setIsCreatingBackup(true);
    try {
      const { blob, uint8Bytes, filename, manifest } = await createEncryptedBackupFile(
        settings.fundName,
        firebaseConfig.projectId ?? '',
        backupPassword
      );

      const exportFile: GeneratedExportFile = {
        blob,
        bytes: uint8Bytes,
        filename,
        mimeType: 'application/json',
      };

      const saved = await saveExportedFileToDevice(exportFile);
      setLastBackupFile(exportFile);

      const newEntry: BackupHistoryEntry = {
        id: manifest.integrityHash.slice(0, 12),
        createdAtIso: manifest.createdAt,
        filename,
        sizeBytes: blob.size,
        totalDocuments: manifest.totalDocuments,
        collectionsCount: manifest.collections.length,
        integrityHashShort: manifest.integrityHash.slice(0, 16),
        schemaVersion: manifest.schemaVersion,
      };
      const updatedHistory = [newEntry, ...backupHistory].slice(0, 10);
      setBackupHistory(updatedHistory);
      saveBackupHistory(updatedHistory);

      setBackupPassword('');
      setBackupConfirmPassword('');
      onNotify(
        `تم إنشاء النسخة الاحتياطية المشفرة بنجاح (${manifest.totalDocuments} سجل، ${formatBytes(blob.size)}) ${saved.method === 'capacitor' ? 'وحفظها في مستندات الجهاز' : ''}.`,
        'success'
      );
    } catch (error) {
      setBackupError(`فشل إنشاء النسخة: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`);
    } finally {
      setIsCreatingBackup(false);
    }
  };

  const handleShareLastBackup = async () => {
    if (!lastBackupFile) return;
    const err = await shareExportedFile(
      lastBackupFile,
      `نسخة احتياطية مشفرة - ${settings.fundName}`,
      `ملف نسخة احتياطية مشفرة بصيغة .sfb لبيانات ${settings.fundName}`
    );
    if (err) {
      onNotify(err, 'info');
    }
  };

  const handleDownloadPreRestoreSafetyBackup = async () => {
    if (!restorePassword.trim()) {
      setRestoreError('أدخل كلمة مرور فك التشفير أولاً ليتم تشفير نسخة الأمان الفورية بها أو أنشئ نسخة من قسم النسخ الاحتياطي.');
      return;
    }
    setIsVerifyingRestore(true);
    try {
      const { blob, uint8Bytes, filename, manifest } = await createEncryptedBackupFile(
        `${settings.fundName}_safety_pre_restore`,
        firebaseConfig.projectId ?? '',
        restorePassword,
        { recordAudit: true }
      );
      await saveExportedFileToDevice({
        blob,
        bytes: uint8Bytes,
        filename,
        mimeType: 'application/json',
      });
      setSafetyBackupDownloaded(true);
      onNotify(`تم تنزيل نسخة الأمان قبل الاستعادة (${manifest.totalDocuments} سجل).`, 'success');
    } catch (err) {
      onNotify(
        `تعذر تنزيل نسخة الأمان: ${err instanceof Error ? err.message : 'خطأ غير معروف'}`,
        'warning'
      );
    } finally {
      setIsVerifyingRestore(false);
    }
  };

  const handleSaveManagerProfileName = async () => {
    const trimmed = profileName.trim();
    if (!trimmed || trimmed.length < 2) {
      onNotify('يرجى إدخال اسم صالح (حرفان على الأقل).', 'warning');
      return;
    }
    if (trimmed === currentUser.name) {
      onNotify('لم يتغير اسم العرض.', 'info');
      return;
    }
    setIsSavingProfile(true);
    try {
      await firestoreService.updateUser(currentUser.id, { name: trimmed });
      if (onRefreshAllData) {
        await onRefreshAllData();
      }
      onNotify('تم تحديث اسم العرض بنجاح وتوثيق العملية في سجل التدقيق.', 'success');
    } catch (err) {
      onNotify(
        `تعذر تحديث الاسم: ${err instanceof Error ? err.message : 'خطأ غير معروف'}`,
        'warning'
      );
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleRestoreFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setRestoreFile(file);
      setRestoreError('');
      setVerifiedBackupData(null);
      setCompatibilityReport(null);
      setReferentialReport(null);
      setRestorePreview(null);
      setRestoreResult(null);
      setShowRestoreConfirm(false);
      setSafetyBackupDownloaded(false);
      setAllowCrossProjectOverride(false);
    }
  };

  const rebuildPreview = async (
    backup: BackupData,
    nextMode: RestoreOptions['mode'],
    nextCollections: BackupCollection[]
  ) => {
    const currentSnapshot = await createBackup(settings.fundName, firebaseConfig.projectId, {
      recordAudit: false,
    });
    const preview = generateRestorePreview(backup, currentSnapshot.collections, {
      mode: nextMode,
      collections: nextCollections.length > 0 ? nextCollections : undefined,
      confirmFullSnapshot: nextMode === 'full-snapshot',
    });
    setRestorePreview(preview);
  };

  const handleVerifyRestore = async () => {
    if (!restoreFile) {
      setRestoreError('يرجى اختيار ملف النسخة الاحتياطية.');
      return;
    }
    if (!restorePassword.trim()) {
      setRestoreError('يرجى إدخال كلمة مرور فك التشفير.');
      return;
    }

    setIsVerifyingRestore(true);
    setRestoreError('');
    setRestoreResult(null);
    try {
      const backup = await verifyAndDecryptBackup(restoreFile, restorePassword);
      const compat = checkBackupCompatibility(backup);
      const refCheck = validateBackupReferentialIntegrity(backup);

      setVerifiedBackupData(backup);
      setCompatibilityReport(compat);
      setReferentialReport(refCheck);

      if (!compat.compatible && !allowCrossProjectOverride) {
        setRestorePreview(null);
        setRestoreError(compat.errors.join(' | '));
        return;
      }

      if (!refCheck.valid) {
        setRestorePreview(null);
        setRestoreError(`فشل التحقق المرجعي: ${refCheck.errors.slice(0, 3).join(' | ')}`);
        return;
      }

      await rebuildPreview(backup, restoreMode, selectedCollections);
      onNotify(
        !compat.compatible && allowCrossProjectOverride
          ? 'تحذير: تم تحميل المعاينة بتجاوز إداري صريح لاختلاف معرف المشروع.'
          : 'تم فك التشفير والتحقق من SHA-256 والسلامة المرجعية بنجاح. راجع المعاينة أدناه.',
        !compat.compatible && allowCrossProjectOverride ? 'warning' : 'success'
      );
    } catch (error) {
      setVerifiedBackupData(null);
      setRestorePreview(null);
      setRestoreError(
        `فشل التحقق: ${error instanceof Error ? error.message : 'كلمة مرور خاطئة أو ملف تالف'}`
      );
    } finally {
      setIsVerifyingRestore(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreFile || !restorePreview) return;
    setIsRestoring(true);
    setRestoreError('');
    try {
      const backup = verifiedBackupData ?? (await verifyAndDecryptBackup(restoreFile, restorePassword));
      const result = await restoreBackup(backup, {
        mode: restoreMode,
        collections: selectedCollections.length > 0 ? selectedCollections : undefined,
        confirmFullSnapshot: restoreMode === 'full-snapshot',
        currentBackupTaken: safetyBackupDownloaded,
        skipCompatibilityCheck: Boolean(
          compatibilityReport && !compatibilityReport.compatible && allowCrossProjectOverride
        ),
        actorUid: currentUser.id,
        actorName: currentUser.name,
      });
      setRestoreResult(result);
      if (result.success) {
        onNotify(
          `تمت الاستعادة بنجاح: +${result.restored} مضاف، ~${result.updated} محدث، -${result.deleted} محذوف`,
          'success'
        );
        if (onRefreshAllData) {
          await onRefreshAllData();
        }
      } else {
        const msg = result.rolledBack
          ? `فشلت الاستعادة وتم التراجع التلقائي للحالة السابقة: ${result.errors.join('، ')}`
          : `فشلت الاستعادة: ${result.errors.join('، ')}`;
        setRestoreError(msg);
        onNotify(msg, 'warning');
      }
    } catch (error) {
      setRestoreError(`فشلت الاستعادة: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`);
    } finally {
      setIsRestoring(false);
      setShowRestoreConfirm(false);
    }
  };

  const toggleCollection = (col: BackupCollection) => {
    setSelectedCollections((prev) =>
      prev.includes(col) ? prev.filter((c) => c !== col) : [...prev, col]
    );
  };

  const toggleAllCollections = () => {
    if (selectedCollections.length === BACKUP_COLLECTIONS.length) {
      setSelectedCollections([]);
    } else {
      setSelectedCollections([...BACKUP_COLLECTIONS]);
    }
  };

  // Custom Permissions handlers
  const openCreateCustomPermModal = () => {
    setEditingCustomPerm(null);
    setCustomPermName('');
    setCustomPermKey('');
    setCustomPermDesc('');
    setCustomPermRoles(['مدير الصندوق']);
    setCustomPermError('');
    setShowCustomPermModal(true);
  };

  const openEditCustomPermModal = (perm: CustomPermission) => {
    setEditingCustomPerm(perm);
    setCustomPermName(perm.name);
    setCustomPermKey(perm.key);
    setCustomPermDesc(perm.description);
    setCustomPermRoles(perm.availableForRoles);
    setCustomPermError('');
    setShowCustomPermModal(true);
  };

  const toggleCustomPermRole = (role: UserRole) => {
    setCustomPermRoles((prev) =>
      prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]
    );
  };

  const handleCustomPermSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCustomPermError('');

    if (!customPermName.trim()) {
      setCustomPermError('يرجى إدخال اسم الصلاحية.');
      return;
    }
    if (!customPermKey.trim()) {
      setCustomPermError('يرجى إدخال مفتاح الصلاحية (معرف فريد).');
      return;
    }
    if (!/^[a-z][a-z0-9_-]*$/.test(customPermKey.trim())) {
      setCustomPermError('مفتاح الصلاحية يجب أن يحتوي على حروف إنجليزية صغيرة وأرقام وشرطات فقط، ويبدأ بحرف.');
      return;
    }
    if (customPermRoles.length === 0) {
      setCustomPermError('يرجى اختيار دور واحد على الأقل.');
      return;
    }
    if (!customPermDesc.trim()) {
      setCustomPermError('يرجى إدخال وصف للصلاحية.');
      return;
    }

    const cleanKey = customPermKey.trim();
    const existingPerm = customPermissions.find(
      (p) => p.key === cleanKey && p.id !== editingCustomPerm?.id
    );
    if (existingPerm) {
      setCustomPermError('مفتاح الصلاحية مستخدم بالفعل.');
      return;
    }

    const systemKeys = SYSTEM_PERMISSIONS.map((p) => p.key);
    if (systemKeys.includes(cleanKey as any)) {
      setCustomPermError('هذا المفتاح محجوز للصلاحيات النظامية.');
      return;
    }

    try {
      if (editingCustomPerm) {
        await customPermissionsService.update(editingCustomPerm.id, {
          name: customPermName.trim(),
          key: cleanKey as any,
          description: customPermDesc.trim(),
          availableForRoles: customPermRoles,
        });
        onNotify('تم تحديث الصلاحية المخصصة بنجاح', 'success');
      } else {
        await customPermissionsService.create({
          name: customPermName.trim(),
          key: cleanKey as any,
          description: customPermDesc.trim(),
          availableForRoles: customPermRoles,
          createdBy: authUser?.name ?? currentUser.name,
          isSystem: false,
        });
        onNotify('تم إنشاء الصلاحية المخصصة بنجاح', 'success');
      }
      setShowCustomPermModal(false);
      await loadCustomPermissions();
    } catch (error) {
      setCustomPermError(
        'فشل حفظ الصلاحية: ' + (error instanceof Error ? error.message : 'خطأ غير معروف')
      );
    }
  };

  const handleConfirmDeleteCustomPerm = async () => {
    if (!deletePermTarget || isDeletingPerm) return;
    setIsDeletingPerm(true);
    try {
      await customPermissionsService.delete(deletePermTarget.id);
      onNotify('تم حذف الصلاحية المخصصة', 'success');
      setDeletePermTarget(null);
      await loadCustomPermissions();
    } catch (error) {
      onNotify(
        'فشل حذف الصلاحية: ' + (error instanceof Error ? error.message : 'خطأ غير معروف'),
        'warning'
      );
    } finally {
      setIsDeletingPerm(false);
    }
  };

  if (currentUser.role !== 'مدير الصندوق' || currentUser.status !== 'نشط') {
    return (
      <div className="bg-white rounded-2xl border border-[#DC5555]/25 p-8 text-center space-y-3">
        <Shield className="w-10 h-10 text-[#DC5555] mx-auto" />
        <h2 className="text-base font-bold text-[#172B45]">غير مصرح بالوصول إلى إعدادات النظام</h2>
        <p className="text-xs text-[#5A687A]">
          صفحة الإعدادات العامة، سجل التدقيق، والنسخ الاحتياطي والاستعادة محصورة بمدير الصندوق فقط.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="إعدادات النظام والإدارة"
        description="مركز إدارة معلومات صندوق الإشراف، عرض التواريخ، السنوات المالية، الحسابات، سجل النشاط، والنسخ الاحتياطي المشفر والاستعادة."
      />

      {/* SECTION 1 & SECTION 2 TOP GRID */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* 1. System Info & Identity */}
        <form
          onSubmit={handleGeneralSubmit}
          className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-[0_1px_3px_rgba(18,59,112,0.04)] space-y-4"
        >
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-[#EAF3FC] text-[#2878C8] flex items-center justify-center shrink-0">
                <Building2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-[#172B45]">1. معلومات النظام والهوية</h3>
                <p className="text-xs text-[#5A687A]">الهوية الرسمية الظاهرة في الشاشات والتقارير المصدرة</p>
              </div>
            </div>
            <LogoMark size={36} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">اسم المشروع / الصندوق</label>
              <input
                type="text"
                required
                value={form.fundName}
                onChange={(e) => setForm({ ...form, fundName: e.target.value })}
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#2878C8]"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">الاسم الفرعي</label>
              <input
                type="text"
                required
                value={form.subName}
                onChange={(e) => setForm({ ...form, subName: e.target.value })}
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#2878C8]"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">الاسم الإنجليزي</label>
              <input
                type="text"
                dir="ltr"
                value={form.englishName ?? APP_SYSTEM_INFO.englishName}
                onChange={(e) => setForm({ ...form, englishName: e.target.value })}
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm text-left focus:outline-none focus:border-[#2878C8]"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">المدينة / المقر</label>
              <input
                type="text"
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#2878C8]"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">العملة الأساسية (محمية)</label>
              <input
                type="text"
                value={`${APP_SYSTEM_INFO.currencyLabel} — ${APP_SYSTEM_INFO.currencySymbol}`}
                readOnly
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-xs sm:text-sm bg-slate-50 text-slate-600 cursor-not-allowed font-medium"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">المنطقة الزمنية المعتمدة</label>
              <div className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-xs sm:text-sm bg-slate-50 text-slate-600 flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#2878C8] shrink-0" />
                <span dir="ltr" className="font-mono font-semibold">{APP_SYSTEM_INFO.timezone}</span>
                <span className="text-[11px] text-[#5A687A]">(السعودية)</span>
              </div>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-[#EAF3FC]/70 border border-[#2878C8]/20 text-[11px] text-[#123B70] leading-relaxed flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[#2878C8]" />
            <span>
              حماية الإعدادات الحساسة: تعديل اسم المشروع أو الاسم الفرعي أو الإنجليزي أو صيغة التاريخ يتطلب نافذة تأكيد صريحة من المدير قبل الحفظ ويُسجّل في سجل التدقيق.
            </span>
          </div>

          <div className="pt-1 flex justify-end">
            <button
              type="submit"
              disabled={isSavingSettings}
              className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-4 rounded-xl bg-[#2878C8] hover:bg-[#123B70] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
            >
              <Save className="w-4 h-4" />
              <span>حفظ معلومات الصندوق</span>
            </button>
          </div>
        </form>

        {/* 2. Display, Language, Date Formats, Notifications */}
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-[0_1px_3px_rgba(18,59,112,0.04)] space-y-4">
          <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100">
            <div className="w-9 h-9 rounded-xl bg-[#EAF3FC] text-[#2878C8] flex items-center justify-center shrink-0">
              <Globe className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-[#172B45]">2. إعدادات العرض واللغة والتواريخ</h3>
              <p className="text-xs text-[#5A687A]">توحيد صيغة التاريخ والتقويم الميلادي وتفضيلات الإشعارات</p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">
                صيغة عرض التواريخ في النظام والتقارير
              </label>
              <select
                value={dateFormatActive}
                onChange={(e) => handleDateFormatSelect(e.target.value as DateDisplayFormat)}
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-sm font-medium focus:outline-none focus:border-[#2878C8]"
              >
                <option value="YYYY-MM-DD">قياسي دولي (YYYY-MM-DD)</option>
                <option value="DD/MM/YYYY">يوم/شهر/سنة (DD/MM/YYYY)</option>
                <option value="ar-SA">ميلادي عربي مفصل (7 ديسمبر 2026)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">معاينة التاريخ الحالي (بتوقيت الرياض)</label>
              <div className="w-full h-11 px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] flex items-center justify-between text-xs font-bold text-[#123B70] tabular-nums">
                <span>{formatDisplayDate(new Date(), dateFormatActive)}</span>
                <span className="text-[11px] font-normal text-[#5A687A]">ميلادي</span>
              </div>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-[#F8FAFC] border border-slate-200/80 text-[11px] text-[#5A687A] leading-relaxed">
            التقويم المعتمد في السنوات المالية هو <strong className="text-[#172B45]">التقويم الميلادي (Gregorian)</strong>. تغيير صيغة العرض يغيّر طريقة العرض فقط ولا يغيّر تواريخ الميلاد التاريخية أو السجلات المالية المخزنة.
          </div>

          <div className="space-y-2 text-sm">
            {[
              { key: 'notifyOnPayment' as const, label: 'إشعار عند تسجيل عملية سداد جديدة' },
              { key: 'notifyOnOverdue' as const, label: 'تنبيه شهري بالاشتراكات المتأخرة' },
              { key: 'notifyOnMarriageAid' as const, label: 'تنبيه عند استحقاق معونة زواج جديدة' },
              { key: 'compactTables' as const, label: 'عرض الجداول والمؤشرات بالوضع المضغوط' },
            ].map((item) => (
              <label
                key={item.key}
                className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200/70 cursor-pointer"
              >
                <span className="text-xs font-semibold text-[#172B45] flex items-center gap-2">
                  <Bell className="w-3.5 h-3.5 text-[#2878C8]" />
                  {item.label}
                </span>
                <input
                  type="checkbox"
                  checked={form[item.key]}
                  onChange={(e) => {
                    const next = buildNormalizedSettingsPayload({
                      ...form,
                      [item.key]: e.target.checked,
                    });
                    setForm(next);
                    onSaveSettings(next);
                  }}
                  className="w-4 h-4 accent-[#2878C8]"
                />
              </label>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">
                يوم التذكير الشهري (1-28)
              </label>
              <input
                type="number"
                min={1}
                max={28}
                value={form.monthlyReminderDay ?? 25}
                onChange={(e) => {
                  const val = Math.min(28, Math.max(1, Number(e.target.value) || 25));
                  const next = buildNormalizedSettingsPayload({ ...form, monthlyReminderDay: val });
                  setForm(next);
                  onSaveSettings(next);
                }}
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm font-bold tabular-nums focus:outline-none focus:border-[#2878C8]"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">
                سياسة تكرار معونة الزواج
              </label>
              <select
                value={form.repeatMarriageAidPolicy ?? 'require_confirmation'}
                onChange={(e) => {
                  const next = buildNormalizedSettingsPayload({
                    ...form,
                    repeatMarriageAidPolicy: e.target.value as NonNullable<
                      typeof form.repeatMarriageAidPolicy
                    >,
                  });
                  setForm(next);
                  onSaveSettings(next);
                }}
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs font-semibold focus:outline-none focus:border-[#2878C8]"
              >
                <option value="require_confirmation">تأكيد صريح ومبرر مكتوب (موصى به)</option>
                <option value="single_only">معونة واحدة فقط لكل عضو</option>
                <option value="allow">سماح متعدد بدون تقييد</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 2B: Financial Year & Fees Configuration */}
      <form
        onSubmit={handleFeesSubmit}
        className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-[0_1px_3px_rgba(18,59,112,0.04)] space-y-4"
      >
        <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100">
          <div className="w-9 h-9 rounded-xl bg-[#EAF3FC] text-[#2878C8] flex items-center justify-center shrink-0">
            <CalendarCog className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-[#172B45]">إعدادات السنوات المالية والرسوم (الميلادية)</h3>
            <p className="text-xs text-[#5A687A]">تعديل رسوم سنة محددة مع حماية المستحقات المسددة والجزئية تلقائياً</p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3.5">
          <div>
            <label className="block text-xs font-bold text-[#172B45] mb-1.5">السنة المالية</label>
            <select
              value={selectedYear}
              onChange={(e) => handleYearSelect(Number(e.target.value))}
              className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm font-bold focus:outline-none focus:border-[#2878C8]"
            >
              {yearConfigs.map((y) => (
                <option key={y.year} value={String(y.year)}>
                  السنة المالية {y.year}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-bold text-[#172B45] mb-1.5">رسوم التأسيس (ر.س)</label>
            <input
              type="number"
              min={0}
              value={foundingFee}
              onChange={(e) => {
                isEditingFeesRef.current = true;
                setFoundingFee(Number(e.target.value) || 0);
              }}
              onBlur={() => {
                isEditingFeesRef.current = false;
              }}
              className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm font-bold tabular-nums focus:outline-none focus:border-[#2878C8]"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-[#172B45] mb-1.5">الاشتراك الشهري (ر.س)</label>
            <input
              type="number"
              min={0}
              step="0.01"
              value={monthlyFee}
              onChange={(e) => {
                isEditingFeesRef.current = true;
                setMonthlyFee(Number(e.target.value) || 0);
              }}
              onBlur={() => {
                isEditingFeesRef.current = false;
              }}
              className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm font-bold tabular-nums focus:outline-none focus:border-[#2878C8]"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-[#172B45] mb-1.5">عدد الأشهر</label>
            <input
              type="number"
              min={1}
              max={12}
              value={monthsCount}
              onChange={(e) => {
                const val = Number(e.target.value);
                if (Number.isFinite(val) && val >= 1 && val <= 12) {
                  isEditingFeesRef.current = true;
                  setMonthsCount(val);
                }
              }}
              onBlur={() => {
                isEditingFeesRef.current = false;
              }}
              className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm font-bold tabular-nums focus:outline-none focus:border-[#2878C8]"
            />
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-xl bg-[#F8FAFC] border border-slate-200/70 text-xs">
          <div>
            <span className="text-[#5A687A]">إجمالي الاشتراك السنوي للعضو في {selectedYear} ({monthsCount} شهراً): </span>
            <strong className="text-[#123B70] tabular-nums">
              {formatCurrency(
                (Number.isFinite(foundingFee) ? foundingFee : 0) +
                  (Number.isFinite(monthlyFee) ? monthlyFee : 0) * monthsCount
              )}
            </strong>
          </div>
          <button
            type="submit"
            disabled={isSavingFees}
            className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-4 rounded-xl bg-[#2878C8] hover:bg-[#123B70] text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50"
          >
            {isSavingFees ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>تحديث رسوم السنة</span>
          </button>
        </div>
      </form>

      {/* SECTION 3: Accounts, Security & Custom Permissions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={handlePasswordSubmit}
          className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-[0_1px_3px_rgba(18,59,112,0.04)] space-y-4"
        >
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-[#EAF3FC] text-[#2878C8] flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-[#172B45]">3. إدارة الحسابات والأمان</h3>
                <p className="text-xs text-[#5A687A]">الحساب النشط وتحديث كلمة المرور الشخصية</p>
              </div>
            </div>
            {onLogout && (
              <button
                type="button"
                onClick={onLogout}
                className="min-h-[38px] px-3 rounded-xl border border-[#DC5555]/30 bg-[#FDF2F2] hover:bg-[#DC5555] text-[#B83838] hover:text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>تسجيل الخروج</span>
              </button>
            )}
          </div>

          <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200/80 space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <span className="text-[#5A687A]">الاسم:</span>{' '}
                <strong className="text-[#172B45]">{currentUser.name}</strong>
              </div>
              <div>
                <span className="text-[#5A687A]">الدور:</span>{' '}
                <StatusIndicator label={currentUser.role} tone="info" />
              </div>
              <div>
                <span className="text-[#5A687A]">البريد / المعرف:</span>{' '}
                <span className="font-mono text-[#172B45]" dir="ltr">{currentUser.username || currentUser.id}</span>
              </div>
              <div>
                <span className="text-[#5A687A]">حالة الحساب:</span>{' '}
                <StatusIndicator label={currentUser.status} tone="success" />
              </div>
            </div>
            <div className="pt-2.5 border-t border-slate-200/70 flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
                placeholder="اسم العرض للمدير"
                className="flex-1 h-9 px-3 rounded-lg border border-slate-200 bg-white text-xs text-[#172B45] focus:outline-none focus:border-[#2878C8]"
              />
              <button
                type="button"
                onClick={handleSaveManagerProfileName}
                disabled={isSavingProfile || profileName.trim() === currentUser.name}
                className="h-9 px-3.5 rounded-lg bg-[#EAF3FC] hover:bg-[#2878C8] text-[#123B70] hover:text-white disabled:opacity-50 text-xs font-semibold transition-colors cursor-pointer shrink-0"
              >
                {isSavingProfile ? 'جاري الحفظ...' : 'تحديث الاسم'}
              </button>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">كلمة المرور الحالية</label>
              <input
                type="password"
                value={currentPass}
                onChange={(e) => {
                  setCurrentPass(e.target.value);
                  setPassError('');
                }}
                placeholder="••••••••"
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#2878C8]"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-[#172B45] mb-1.5">كلمة المرور الجديدة</label>
                <input
                  type="password"
                  value={newPass}
                  onChange={(e) => {
                    setNewPass(e.target.value);
                    setPassError('');
                  }}
                  placeholder="8 خانات فأكثر"
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#2878C8]"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#172B45] mb-1.5">تأكيد كلمة المرور</label>
                <input
                  type="password"
                  value={confirmPass}
                  onChange={(e) => {
                    setConfirmPass(e.target.value);
                    setPassError('');
                  }}
                  placeholder="••••••••"
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#2878C8]"
                />
              </div>
            </div>
          </div>

          {passError && (
            <div className="p-2.5 rounded-xl bg-[#DC5555]/10 border border-[#DC5555]/25 text-[#B83838] text-xs font-semibold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{passError}</span>
            </div>
          )}

          <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 text-[11px] text-amber-900 leading-relaxed flex items-start gap-2">
            <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
            <span>
              يستخدم التطبيق Firebase Authentication (Client SDK): يستطيع المستخدم تغيير كلمة مروره الشخصية هنا مباشرة. أما إنشاء الحسابات، تغيير أدوارها، تفعيل/تعطيل الوصول، أو إرسال رابط استعادة كلمة المرور للمستخدمين الآخرين فيتم عبر شاشة «المستخدمون».
            </span>
          </div>

          <div className="pt-1 flex justify-end">
            <button
              type="submit"
              disabled={isChangingPassword}
              className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-4 rounded-xl bg-[#123B70] hover:bg-[#0e2e58] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
            >
              {isChangingPassword ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>جاري التحديث...</span>
                </>
              ) : (
                <span>تغيير كلمة المرور الشخصية</span>
              )}
            </button>
          </div>
        </form>

        {/* Account Links, Directory Sync & Audit Summary (Section 4) */}
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-[#EAF3FC] text-[#123B70] flex items-center justify-center shrink-0">
                  <Layers className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs sm:text-sm font-bold text-[#172B45] truncate">
                    المجموعات ({groups.length})
                  </div>
                  <div className="text-[11px] text-[#5A687A] truncate">تنظيم المجموعات</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('groups')}
                className="min-h-[44px] px-4 rounded-xl bg-[#EAF3FC] hover:bg-[#2878C8] text-[#123B70] hover:text-white text-xs font-bold transition-colors shrink-0 cursor-pointer"
              >
                فتح
              </button>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-[#EAF3FC] text-[#123B70] flex items-center justify-center shrink-0">
                  <Users className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs sm:text-sm font-bold text-[#172B45] truncate">
                    المستخدمون ({users.length})
                  </div>
                  <div className="text-[11px] text-[#5A687A] truncate">إدارة الحسابات والأدوار</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('users')}
                className="min-h-[44px] px-4 rounded-xl bg-[#EAF3FC] hover:bg-[#2878C8] text-[#123B70] hover:text-white text-xs font-bold transition-colors shrink-0 cursor-pointer"
              >
                فتح
              </button>
            </div>
          </div>

          {currentUser.role === 'مدير الصندوق' && (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <h4 className="text-sm font-bold text-[#172B45] flex items-center gap-2">
                  <RotateCcw className="w-4 h-4 text-[#2878C8]" />
                  <span>مزامنة دليل الأعضاء للقطات</span>
                </h4>
                <p className="text-xs text-[#5A687A] leading-relaxed">
                  يحدّث القائمة المصغّرة التي تظهر لمسؤول القطات دون كشف أرقام الهوية أو الجوال.
                </p>
                {lastDirectorySync && (
                  <div className="text-xs font-semibold text-[#127C51] pt-1 tabular-nums">
                    الإجمالي: {lastDirectorySync.total} · محدث: {lastDirectorySync.synced} · محذوف: {lastDirectorySync.removed}
                  </div>
                )}
              </div>
              <button
                type="button"
                disabled={isSyncingDirectory}
                onClick={handleSyncMemberDirectory}
                className="w-full sm:w-auto min-h-[44px] px-4 rounded-xl bg-[#2878C8] hover:bg-[#123B70] text-white text-xs font-semibold transition-colors cursor-pointer inline-flex items-center justify-center gap-2 shrink-0 disabled:opacity-50"
              >
                {isSyncingDirectory ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                <span>{isSyncingDirectory ? 'جاري المزامنة...' : 'مزامنة الآن'}</span>
              </button>
            </div>
          )}

          {/* SECTION 4: Audit Log Access & Immutability Overview */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)] space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#EAF3FC] text-[#2878C8] flex items-center justify-center shrink-0">
                  <FileClock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-[#172B45]">4. سجل النشاط والتدقيق (Append-Only)</h3>
                  <p className="text-xs text-[#5A687A]">توثيق غير قابل للتعديل أو الحذف لجميع العمليات الحساسة</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('audit-logs')}
                className="min-h-[44px] px-4 rounded-xl bg-[#123B70] hover:bg-[#0e2e58] text-white text-xs font-bold transition-colors shrink-0 cursor-pointer"
              >
                استعراض السجل
              </button>
            </div>
            <p className="text-xs text-[#5A687A] leading-relaxed">
              تُحمى وثائق <code dir="ltr" className="text-[#123B70] font-mono">audit_logs</code> على مستوى قواعد Firestore ضد التعديل أو الحذف، وتُنقّح تلقائياً من كلمات المرور والمفاتيح السرية مع فهرسة حسب القسم والحالة وتوقيت الرياض.
            </p>
          </div>
        </div>
      </div>

      {/* SECTION 5 & SECTION 6: Backup & Safe Restore */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* 5. Encrypted Backup */}
        <form
          onSubmit={handleCreateBackup}
          className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-[0_1px_3px_rgba(18,59,112,0.04)] space-y-4"
        >
          <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100">
            <div className="w-9 h-9 rounded-xl bg-[#EAF3FC] text-[#2878C8] flex items-center justify-center shrink-0">
              <Download className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-[#172B45]">5. النسخ الاحتياطي المشفر (.sfb)</h3>
              <p className="text-xs text-[#5A687A]">
                تشفير AES-GCM-256 + ضغط GZIP + بصمة تحقق SHA-256 لجميع الـ {BACKUP_COLLECTIONS.length} مجموعة
              </p>
            </div>
          </div>

          {!encryptionSupported && (
            <div className="p-3 rounded-xl bg-[#DC5555]/10 border border-[#DC5555]/30 text-[#B83838] text-xs font-semibold flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                التشفير المحلي (Web Crypto AES-GCM-256) غير مدعوم في هذه البيئة أو المتصفح. تم تعطيل إنشاء النسخ الاحتياطية لمنع إخراج بيانات الأعضاء والأرصدة المالية بصيغة غير مشفرة.
              </span>
            </div>
          )}

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">كلمة مرور تشفير النسخة</label>
              <div className="relative">
                <input
                  type={backupPasswordVisible ? 'text' : 'password'}
                  value={backupPassword}
                  onChange={(e) => {
                    setBackupPassword(e.target.value);
                    setBackupError('');
                  }}
                  placeholder="8 خانات على الأقل"
                  className="w-full h-11 pr-3.5 pl-12 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#2878C8]"
                />
                <button
                  type="button"
                  onClick={() => setBackupPasswordVisible(!backupPasswordVisible)}
                  aria-label={backupPasswordVisible ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                  className="absolute left-1 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center text-[#5A687A] hover:text-[#172B45] cursor-pointer"
                >
                  {backupPasswordVisible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">تأكيد كلمة المرور</label>
              <input
                type={backupPasswordVisible ? 'text' : 'password'}
                value={backupConfirmPassword}
                onChange={(e) => {
                  setBackupConfirmPassword(e.target.value);
                  setBackupError('');
                }}
                placeholder="أعد إدخال كلمة المرور"
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#2878C8]"
              />
            </div>

            {backupError && (
              <div className="p-2.5 rounded-xl bg-[#DC5555]/10 border border-[#DC5555]/25 text-[#B83838] text-xs font-semibold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{backupError}</span>
              </div>
            )}
          </div>

          <div className="flex flex-col sm:flex-row sm:justify-end gap-2">
            {lastBackupFile && (
              <button
                type="button"
                onClick={handleShareLastBackup}
                className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-4 rounded-xl bg-[#EAF3FC] hover:bg-[#2878C8] text-[#123B70] hover:text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
              >
                <Share2 className="w-4 h-4" />
                <span>مشاركة آخر نسخة</span>
              </button>
            )}
            <button
              type="submit"
              disabled={isCreatingBackup || !encryptionSupported}
              className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-5 rounded-xl bg-[#2878C8] hover:bg-[#123B70] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
            >
              {isCreatingBackup ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>{isCreatingBackup ? 'جاري التشفير...' : 'إنشاء وحفظ النسخة الاحتياطية'}</span>
            </button>
          </div>

          <div className="p-3 rounded-xl bg-[#F8FAFC] border border-slate-200/80 text-[11px] text-[#5A687A] leading-relaxed">
            تنبيه أمني: يتم تجريد كلمات المرور وجلسات المصادقة تلقائياً من النسخة، ولا تُحفظ كلمة مرور التشفير في قاعدة البيانات أو السجل المحلي. فقدانها يجعل فك تشفير الملف مستحيلاً.
          </div>

          {backupHistory.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-slate-100">
              <div className="text-xs font-bold text-[#172B45]">سجل النسخ المحلية (بيانات وصفية فقط)</div>
              <div className="max-h-40 overflow-y-auto space-y-1.5">
                {backupHistory.map((item) => (
                  <div
                    key={`${item.id}-${item.createdAtIso}`}
                    className="p-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200/70 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="font-semibold text-[#123B70] truncate max-w-[220px]" dir="ltr">
                      {item.filename}
                    </div>
                    <div className="text-[#5A687A] tabular-nums">
                      {formatDisplayDate(item.createdAtIso, dateFormatActive, { includeTime: true })} · {item.totalDocuments} سجل · {formatBytes(item.sizeBytes)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </form>

        {/* 6. Verified Safe Restore */}
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-[0_1px_3px_rgba(18,59,112,0.04)] space-y-4">
          <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100">
            <div className="w-9 h-9 rounded-xl bg-[#FDF2F2] text-[#DC5555] flex items-center justify-center shrink-0">
              <Upload className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-[#172B45]">6. استعادة البيانات الآمنة</h3>
              <p className="text-xs text-[#5A687A]">فحص سلامة وتوافق، معاينة قبل التنفيذ، وتراجع تلقائي عند أي خطأ</p>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">ملف النسخة الاحتياطية (.sfb)</label>
              <div className="relative">
                <input
                  type="file"
                  accept=".sfb,application/json"
                  onChange={handleRestoreFileSelect}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                />
                <div className="p-4 rounded-xl border-2 border-dashed border-slate-200 text-center hover:border-[#2878C8] transition-colors">
                  <Upload className="w-7 h-7 text-[#5A687A] mx-auto mb-1.5" />
                  <p className="text-xs font-semibold text-[#172B45]">
                    {restoreFile ? restoreFile.name : 'اختر ملف .sfb أو اسحبه هنا'}
                  </p>
                  <p className="text-[11px] text-[#5A687A] mt-0.5">
                    {restoreFile ? formatBytes(restoreFile.size) : 'صيغة .sfb المشفرة فقط'}
                  </p>
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">كلمة مرور فك التشفير</label>
              <div className="relative">
                <input
                  type={restorePasswordVisible ? 'text' : 'password'}
                  value={restorePassword}
                  onChange={(e) => {
                    setRestorePassword(e.target.value);
                    setRestoreError('');
                  }}
                  placeholder="كلمة مرور النسخة الاحتياطية"
                  className="w-full h-11 pr-3.5 pl-12 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#2878C8]"
                />
                <button
                  type="button"
                  onClick={() => setRestorePasswordVisible(!restorePasswordVisible)}
                  aria-label={restorePasswordVisible ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                  className="absolute left-1 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center text-[#5A687A] hover:text-[#172B45] cursor-pointer"
                >
                  {restorePasswordVisible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-[#172B45] mb-1.5">وضع الاستعادة</label>
                <select
                  value={restoreMode}
                  onChange={async (e) => {
                    const nextMode = e.target.value as RestoreOptions['mode'];
                    setRestoreMode(nextMode);
                    if (verifiedBackupData) {
                      await rebuildPreview(verifiedBackupData, nextMode, selectedCollections);
                    }
                  }}
                  className="w-full h-11 px-3 rounded-xl border border-slate-200 text-xs font-semibold focus:outline-none focus:border-[#2878C8]"
                >
                  <option value="missing-only">إضافة السجلات المفقودة فقط (آمن)</option>
                  <option value="update-existing">تحديث القابلة للتعديل وإضافة المفقودة</option>
                  <option value="full-snapshot">لقطة كاملة (تحذف الزائد من الجداول المسموحة)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-[#172B45] mb-1.5">المجموعات المستهدفة</label>
                <div className="text-xs text-[#5A687A] h-11 px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] flex items-center justify-between">
                  <span>
                    {selectedCollections.length === 0
                      ? `الكل (${BACKUP_COLLECTIONS.length})`
                      : `${selectedCollections.length} محددة`}
                  </span>
                  <button
                    type="button"
                    onClick={toggleAllCollections}
                    className="text-[#2878C8] font-bold hover:underline cursor-pointer"
                  >
                    {selectedCollections.length === BACKUP_COLLECTIONS.length ? 'إلغاء' : 'تحديد الكل'}
                  </button>
                </div>
              </div>
            </div>

            <div className="max-h-36 overflow-y-auto p-2.5 rounded-xl border border-slate-200 bg-[#F8FAFC] grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {BACKUP_COLLECTIONS.map((col) => (
                <label key={col} className="flex items-center gap-2 text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedCollections.includes(col)}
                    onChange={async () => {
                      const nextCols = selectedCollections.includes(col)
                        ? selectedCollections.filter((c) => c !== col)
                        : [...selectedCollections, col];
                      toggleCollection(col);
                      if (verifiedBackupData) {
                        await rebuildPreview(verifiedBackupData, restoreMode, nextCols);
                      }
                    }}
                    className="w-4 h-4 accent-[#2878C8]"
                  />
                  <span className="truncate text-[#172B45]">
                    {COLLECTION_AR_LABELS[col]}{' '}
                    {IMMUTABLE_LEDGER_COLLECTIONS.has(col) && (
                      <span className="text-[10px] text-[#2878C8]">(محمي)</span>
                    )}
                  </span>
                </label>
              ))}
            </div>

            {restoreError && (
              <div className="p-2.5 rounded-xl bg-[#DC5555]/10 border border-[#DC5555]/25 text-[#B83838] text-xs font-semibold flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{restoreError}</span>
              </div>
            )}

            {verifiedBackupData && compatibilityReport && !compatibilityReport.compatible && (
              <div className="p-3 rounded-xl bg-[#DC5555]/10 border border-[#DC5555]/35 text-xs space-y-2">
                <div className="font-bold text-[#B83838] flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>تحذير حرج: النسخة الاحتياطية من مشروع مختلف!</span>
                </div>
                <p className="text-[#7F1D1D] leading-relaxed">
                  معرف مشروع النسخة: <code className="font-mono" dir="ltr">{verifiedBackupData.manifest.projectId || '—'}</code> — المشروع الحالي: <code className="font-mono" dir="ltr">{firebaseConfig.projectId || '—'}</code>. لا يُنصح بالاستعادة عبر مشروع مختلف إلا بقرار إداري صريح.
                </p>
                <label className="flex items-start gap-2 cursor-pointer text-[#7F1D1D] font-semibold">
                  <input
                    type="checkbox"
                    checked={allowCrossProjectOverride}
                    onChange={async (e) => {
                      const checked = e.target.checked;
                      setAllowCrossProjectOverride(checked);
                      if (checked && verifiedBackupData && referentialReport?.valid) {
                        setRestoreError('');
                        await rebuildPreview(verifiedBackupData, restoreMode, selectedCollections);
                      } else if (!checked) {
                        setRestorePreview(null);
                        setRestoreError(compatibilityReport.errors.join(' | '));
                      }
                    }}
                    className="w-4 h-4 accent-[#DC5555] mt-0.5"
                  />
                  <span>أقرّ كمدير للصندوق بقرار إداري صريح بالسماح بمعاينة واستعادة هذه النسخة رغم اختلاف معرف المشروع.</span>
                </label>
              </div>
            )}

            <div className="p-2.5 rounded-xl bg-amber-50/70 border border-amber-200 text-[11px] text-amber-900 leading-relaxed flex items-start gap-2">
              <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <span>
                <strong>حدود استعادة حسابات الدخول:</strong> تشمل النسخة المشفرة مستندات <code dir="ltr" className="font-mono">system_users</code> وأدوارها دون كلمات المرور أو رموز الجلسات، ولا تستعيد حسابات Firebase Authentication تلقائياً. عند نقل البيئة يجب إنشاء حسابات الدخول أو إعادة ربطها عبر شاشة «المستخدمون» أو Firebase Console.
              </span>
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setRestoreFile(null);
                setVerifiedBackupData(null);
                setCompatibilityReport(null);
                setReferentialReport(null);
                setRestorePreview(null);
                setRestoreResult(null);
                setRestoreError('');
                setRestorePassword('');
              }}
              disabled={isVerifyingRestore || isRestoring}
              className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-xs sm:text-sm font-semibold text-[#172B45] cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              <span>مسح</span>
            </button>
            <button
              type="button"
              onClick={handleVerifyRestore}
              disabled={!restoreFile || isVerifyingRestore || isRestoring}
              className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-1.5 px-5 rounded-xl bg-[#2878C8] hover:bg-[#123B70] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold cursor-pointer"
            >
              {isVerifyingRestore ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              <span>{isVerifyingRestore ? 'جاري التحقق...' : 'فحص التوافق والمعاينة'}</span>
            </button>
          </div>

          {/* Verified Manifest, Compatibility & Preview */}
          {verifiedBackupData && restorePreview && (
            <div className="space-y-3 pt-3 border-t border-slate-100">
              <div className="p-3 rounded-xl bg-[#EAF3FC]/60 border border-[#2878C8]/25 text-xs space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-[#123B70]">ملف متحقق (SHA-256 سليم)</strong>
                  <span className="font-mono text-[11px] text-[#5A687A]" dir="ltr">
                    v{verifiedBackupData.manifest.schemaVersion} · {verifiedBackupData.manifest.integrityHash.slice(0, 14)}…
                  </span>
                </div>
                <div className="text-[#5A687A] tabular-nums">
                  تاريخ الإنشاء: {formatDisplayDate(verifiedBackupData.manifest.createdAt, dateFormatActive, { includeTime: true })} · المنشئ: {verifiedBackupData.manifest.createdByName || '—'} · إجمالي السجلات: {verifiedBackupData.manifest.totalDocuments}
                </div>
                {referentialReport && (
                  <div className="text-[#127C51] font-semibold">
                    تم اجتياز الفحص المرجعي لـ {referentialReport.checkedCount} علاقة مالية وإدارية بدون أخطاء.
                  </div>
                )}
                {compatibilityReport?.warnings.map((w, i) => (
                  <div key={i} className="text-[#A6630C] flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>

              <div className="p-3 rounded-xl bg-[#F8FAFC] border border-slate-200/80 space-y-2.5">
                <div className="grid grid-cols-3 gap-2 text-center text-xs tabular-nums">
                  <div className="p-2 rounded-lg bg-[#16A36A]/10 border border-[#16A36A]/25">
                    <div className="font-bold text-[#127C51]">{restorePreview.totalToAdd}</div>
                    <div className="text-[#127C51]">لإضافة</div>
                  </div>
                  <div className="p-2 rounded-lg bg-[#E99A35]/14 border border-[#E99A35]/30">
                    <div className="font-bold text-[#A6630C]">{restorePreview.totalToUpdate}</div>
                    <div className="text-[#A6630C]">لتحديث</div>
                  </div>
                  <div className="p-2 rounded-lg bg-[#DC5555]/10 border border-[#DC5555]/25">
                    <div className="font-bold text-[#B83838]">{restorePreview.totalToDelete}</div>
                    <div className="text-[#B83838]">للحذف</div>
                  </div>
                </div>

                {restorePreview.warnings.length > 0 && (
                  <ul className="space-y-1 text-[11px] text-[#A6630C]">
                    {restorePreview.warnings.map((w, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{w}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="max-h-48 overflow-y-auto p-2.5 rounded-xl border border-slate-200/80 space-y-1.5">
                {restorePreview.collections
                  .filter((c) => c.backupCount > 0 || c.toDelete > 0)
                  .map((col) => (
                    <div key={col.name} className="p-2 rounded-lg bg-white border border-slate-100 flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[#172B45]">
                        {COLLECTION_AR_LABELS[col.name as BackupCollection] ?? col.name}
                      </span>
                      <div className="flex items-center gap-2.5 tabular-nums text-[11px]">
                        <span className="text-[#5A687A]">{col.backupCount}/{col.currentCount}</span>
                        <span className="text-[#127C51]">+{col.toAdd}</span>
                        <span className="text-[#A6630C]">~{col.toUpdate}</span>
                        <span className="text-[#B83838]">-{col.toDelete}</span>
                      </div>
                    </div>
                  ))}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleDownloadPreRestoreSafetyBackup}
                  disabled={isVerifyingRestore || isRestoring}
                  className="min-h-[42px] px-3.5 rounded-xl border border-[#2878C8]/30 bg-[#EAF3FC] hover:bg-[#2878C8] text-[#123B70] hover:text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{safetyBackupDownloaded ? 'تم تنزيل نسخة الأمان ✓' : 'تنزيل نسخة أمان قبل التنفيذ'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowRestoreConfirm(true)}
                  disabled={isRestoring}
                  className={`min-h-[44px] px-5 rounded-xl font-semibold text-xs sm:text-sm text-white inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                    restoreMode === 'full-snapshot'
                      ? 'bg-[#DC5555] hover:bg-[#B83838]'
                      : 'bg-[#123B70] hover:bg-[#0e2e58]'
                  } disabled:opacity-50`}
                >
                  {isRestoring ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  <span>{isRestoring ? 'جاري التنفيذ...' : 'تنفيذ الاستعادة الآمنة'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Post-restore Report */}
          {restoreResult && (
            <div className="space-y-3 pt-3 border-t border-slate-100">
              {restoreResult.rolledBack && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs font-semibold">
                  تم التراجع التلقائي عن الاستعادة لحماية اتساق قاعدة البيانات: {restoreResult.rollbackDetails?.join(' ')}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center tabular-nums">
                <div className="p-2.5 rounded-xl bg-[#16A36A]/10 border border-[#16A36A]/25">
                  <div className="text-lg font-bold text-[#127C51]">{restoreResult.restored}</div>
                  <div className="text-[11px] text-[#127C51]">مضاف</div>
                </div>
                <div className="p-2.5 rounded-xl bg-[#E99A35]/14 border border-[#E99A35]/30">
                  <div className="text-lg font-bold text-[#A6630C]">{restoreResult.updated}</div>
                  <div className="text-[11px] text-[#A6630C]">محدث</div>
                </div>
                <div className="p-2.5 rounded-xl bg-[#DC5555]/10 border border-[#DC5555]/25">
                  <div className="text-lg font-bold text-[#B83838]">{restoreResult.deleted}</div>
                  <div className="text-[11px] text-[#B83838]">محذوف</div>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-100 border border-slate-200">
                  <div className="text-lg font-bold text-[#5A687A]">{restoreResult.skipped}</div>
                  <div className="text-[11px] text-[#5A687A]">متخطى</div>
                </div>
              </div>

              {restoreResult.balanceVerification && (
                <div
                  className={`p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                    restoreResult.balanceVerification.verified
                      ? 'bg-[#ECFDF5] border-[#16A36A]/25 text-[#065F46]'
                      : 'bg-[#FDF2F2] border-[#DC5555]/25 text-[#B83838]'
                  }`}
                >
                  <span className="font-bold">
                    {restoreResult.balanceVerification.verified
                      ? 'التحقق المالي بعد الاستعادة: الرصيد مطابق 100%'
                      : 'تحذير: يوجد فارق في الرصيد بعد الاستعادة'}
                  </span>
                  <span className="tabular-nums font-semibold">
                    الرصيد الفعلي: {formatCurrency(restoreResult.balanceVerification.actualPostRestoreBalance)}
                  </span>
                </div>
              )}

              {restoreResult.warnings.length > 0 && (
                <ul className="space-y-1 text-[11px] text-[#A6630C] bg-amber-50/70 p-2.5 rounded-xl border border-amber-200">
                  {restoreResult.warnings.map((w, i) => (
                    <li key={i}>• {w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Custom Permissions Management */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-[0_1px_3px_rgba(18,59,112,0.04)] space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#FDF2F2] text-[#B83838] flex items-center justify-center shrink-0">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-[#172B45]">إدارة الصلاحيات المخصصة والنظامية</h3>
              <p className="text-xs text-[#5A687A]">إنشاء صلاحيات إضافية للأدوار وتوثيق صلاحيات النظام الثابتة</p>
            </div>
          </div>
          <button
            type="button"
            onClick={openCreateCustomPermModal}
            className="w-full sm:w-auto min-h-[44px] px-4 rounded-xl bg-[#2878C8] hover:bg-[#123B70] text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer inline-flex items-center justify-center gap-2"
          >
            <Plus className="w-4 h-4" />
            <span>إضافة صلاحية مخصصة</span>
          </button>
        </div>

        {customPermsLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="w-6 h-6 animate-spin text-[#2878C8]" />
          </div>
        ) : customPermissions.length === 0 ? (
          <div className="text-center py-6 text-[#5A687A]">
            <Shield className="w-9 h-9 mx-auto mb-2 text-slate-300" />
            <p className="text-sm font-semibold text-[#172B45]">لا توجد صلاحيات مخصصة</p>
            <p className="text-xs text-[#5A687A] mt-1">يمكنك إضافة صلاحية مخصصة وربطها بالأدوار المعتمدة</p>
          </div>
        ) : (
          <div className="space-y-3">
            {customPermissions.map((perm) => (
              <div key={perm.id} className="p-4 rounded-xl border border-slate-100 bg-white hover:bg-[#F8FAFC] transition-colors">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                      <span className="font-semibold text-[#172B45]">{perm.name}</span>
                      <span className="text-[11px] px-2 py-0.5 rounded-lg bg-[#EAF3FC] text-[#123B70] font-mono">
                        {perm.key}
                      </span>
                      {perm.isSystem && (
                        <span className="text-[11px] px-2 py-0.5 rounded-lg bg-[#FEF3C7] text-[#A6630C] font-medium">
                          نظامية
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#5A687A] mb-2">{perm.description}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {perm.availableForRoles.map((role) => (
                        <span key={role} className="text-[11px] px-2 py-0.5 rounded-lg bg-[#EAF3FC] text-[#123B70] font-medium">
                          {role}
                        </span>
                      ))}
                    </div>
                  </div>
                  {!perm.isSystem && (
                    <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                      <button
                        type="button"
                        onClick={() => openEditCustomPermModal(perm)}
                        className="flex-1 sm:flex-initial min-h-[42px] px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-[#172B45] cursor-pointer inline-flex items-center justify-center gap-1.5"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                        <span>تعديل</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletePermTarget(perm)}
                        className="flex-1 sm:flex-initial min-h-[42px] px-3 rounded-xl bg-[#FDF2F2] hover:bg-[#DC5555]/15 text-[#B83838] text-xs font-semibold cursor-pointer inline-flex items-center justify-center gap-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>حذف</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="pt-3 border-t border-slate-100">
          <h4 className="text-xs font-bold text-[#172B45] mb-3 flex items-center gap-2">
            <KeySquare className="w-4 h-4 text-[#2878C8]" />
            <span>الصلاحيات النظامية الثابتة</span>
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {SYSTEM_PERMISSIONS.map((perm) => (
              <div key={perm.key} className="p-3 rounded-xl bg-[#F8FAFC] border border-slate-100">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-semibold text-[#172B45] text-xs">{perm.name}</span>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-[#EAF3FC] text-[#123B70] font-mono">
                    {perm.key}
                  </span>
                </div>
                <p className="text-[11px] text-[#5A687A] mb-2">{perm.description}</p>
                <div className="flex flex-wrap gap-1">
                  {perm.availableForRoles.map((role) => (
                    <span key={role} className="text-[10px] px-1.5 py-0.5 rounded bg-[#EAF3FC] text-[#2878C8] font-medium">
                      {role}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Sensitive Settings Confirmation Modal */}
      <Modal
        isOpen={Boolean(pendingSensitiveSettings)}
        onClose={() => !isSavingSettings && setPendingSensitiveSettings(null)}
        title="تأكيد تعديل إعدادات حساسة للنظام"
        subtitle="تغيير بيانات الهوية أو صيغة العرض يؤثر على التقارير والفواتير عبر جميع الصفحات"
        size="md"
      >
        {pendingSensitiveSettings && (
          <form onSubmit={handleConfirmSensitiveSettingsSave} className="space-y-4 text-xs">
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-1">
              <div className="font-bold">الحقول المراد تعديلها:</div>
              <ul className="list-disc pr-5 space-y-0.5">
                {pendingSensitiveSettings.changedLabels.map((lbl, idx) => (
                  <li key={idx}>{lbl}</li>
                ))}
              </ul>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">
                سبب التعديل (اختياري — يُحفظ في سجل التدقيق)
              </label>
              <input
                type="text"
                value={sensitiveChangeReason}
                onChange={(e) => setSensitiveChangeReason(e.target.value)}
                placeholder="مثال: توحيد عرض التواريخ في التقارير المالية"
                className="w-full h-10 px-3 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#2878C8]"
              />
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isSavingSettings}
                onClick={() => {
                  setPendingSensitiveSettings(null);
                  setForm(settings);
                }}
                className="w-full sm:w-auto min-h-[44px] px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs sm:text-sm font-semibold text-[#172B45] cursor-pointer"
              >
                تراجع
              </button>
              <button
                type="submit"
                disabled={isSavingSettings}
                className="w-full sm:w-auto min-h-[44px] px-5 rounded-xl bg-[#2878C8] hover:bg-[#123B70] text-xs sm:text-sm font-semibold text-white inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                {isSavingSettings && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>تأكيد وحفظ التغييرات</span>
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Restore Confirmation Modal */}
      <ConfirmModal
        isOpen={showRestoreConfirm}
        onClose={() => !isRestoring && setShowRestoreConfirm(false)}
        onConfirm={handleConfirmRestore}
        title={
          restoreMode === 'full-snapshot'
            ? 'تحذير حرج: تأكيد الاستعادة الكاملة'
            : 'تأكيد تنفيذ استعادة النسخة الاحتياطية'
        }
        message={
          restorePreview
            ? `سيتم تطبيق وضع "${restoreMode === 'missing-only' ? 'إضافة المفقود فقط' : restoreMode === 'update-existing' ? 'تحديث وإضافة المفقود' : 'اللقطة الكاملة'}" (${restorePreview.totalToAdd} إضافة، ${restorePreview.totalToUpdate} تحديث، ${restorePreview.totalToDelete} حذف). سيتم إنشاء نسخة أمان في الذاكرة قبل التنفيذ وإجراء تراجع تلقائي عند أي خطأ، مع حماية الدفاتر المالية غير القابلة للتعديل.`
            : 'هل أنت متأكد من المتابعة؟'
        }
        confirmLabel={
          isRestoring
            ? 'جاري التنفيذ...'
            : restoreMode === 'full-snapshot'
              ? 'نعم، نفّذ الاستعادة الكاملة'
              : 'تنفيذ الاستعادة'
        }
        variant={restoreMode === 'full-snapshot' ? 'danger' : 'primary'}
      />

      {/* Delete Custom Permission Confirmation Modal */}
      <ConfirmModal
        isOpen={Boolean(deletePermTarget)}
        onClose={() => !isDeletingPerm && setDeletePermTarget(null)}
        onConfirm={handleConfirmDeleteCustomPerm}
        title="تأكيد حذف الصلاحية المخصصة"
        message={
          deletePermTarget
            ? `هل أنت متأكد من حذف الصلاحية "${deletePermTarget.name}" (${deletePermTarget.key})؟`
            : ''
        }
        confirmLabel={isDeletingPerm ? 'جاري الحذف...' : 'حذف الصلاحية'}
        variant="danger"
      />

      {/* Create / Edit Custom Permission Modal */}
      <Modal
        isOpen={showCustomPermModal}
        onClose={() => setShowCustomPermModal(false)}
        title={editingCustomPerm ? 'تعديل صلاحية مخصصة' : 'إضافة صلاحية مخصصة جديدة'}
        subtitle="ربط الصلاحية المخصصة بالأدوار المصرح لها في النظام"
        size="md"
      >
        <form onSubmit={handleCustomPermSubmit} className="space-y-4 text-xs">
          {customPermError && (
            <div className="p-2.5 rounded-xl bg-[#DC5555]/10 border border-[#DC5555]/25 text-[#B83838] font-semibold">
              {customPermError}
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-[#172B45] mb-1.5">اسم الصلاحية</label>
            <input
              type="text"
              required
              value={customPermName}
              onChange={(e) => setCustomPermName(e.target.value)}
              placeholder="مثال: تصدير التقارير المفصلة"
              className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#2878C8]"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-[#172B45] mb-1.5">المفتاح الفريد (Key)</label>
            <input
              type="text"
              required
              dir="ltr"
              value={customPermKey}
              onChange={(e) => setCustomPermKey(e.target.value)}
              disabled={Boolean(editingCustomPerm)}
              placeholder="export_detailed_reports"
              className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm font-mono text-left focus:outline-none focus:border-[#2878C8] disabled:bg-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-[#172B45] mb-1.5">الوصف</label>
            <textarea
              rows={2}
              required
              value={customPermDesc}
              onChange={(e) => setCustomPermDesc(e.target.value)}
              placeholder="اشرح متى تُستخدم هذه الصلاحية..."
              className="w-full p-3 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-[#2878C8]"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-[#172B45] mb-2">الأدوار المتاحة</label>
            <div className="flex flex-wrap gap-2">
              {ALL_ROLES.filter((role) => role !== 'مسؤول القطات').map((role) => (
                <label
                  key={role}
                  className="flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-200 bg-[#F8FAFC] cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={customPermRoles.includes(role)}
                    onChange={() => toggleCustomPermRole(role)}
                    className="w-4 h-4 accent-[#2878C8]"
                  />
                  <span className="font-semibold text-[#172B45]">{role}</span>
                </label>
              ))}
            </div>
            <p className="text-[11px] text-[#5A687A] mt-1.5">
              ملاحظة: دور «مسؤول القطات» معزول أمنياً بقائمة واحدة فقط (القطات) ولا تُمنح له صلاحيات نظام إضافية.
            </p>
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowCustomPermModal(false)}
              className="w-full sm:w-auto min-h-[44px] px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs sm:text-sm font-semibold text-[#172B45] cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="w-full sm:w-auto min-h-[44px] px-5 rounded-xl bg-[#2878C8] hover:bg-[#123B70] text-xs sm:text-sm font-semibold text-white cursor-pointer"
            >
              {editingCustomPerm ? 'حفظ التعديلات' : 'إنشاء الصلاحية'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Safe Year Fee Impact Confirmation Modal */}
      <Modal
        isOpen={Boolean(feeImpactConfirm)}
        onClose={() => !isSavingFees && setFeeImpactConfirm(null)}
        title={`تأكيد تعديل رسوم السنة المالية ${feeImpactConfirm?.nextConfig.year ?? ''}`}
        subtitle="توجد مستحقات منشأة مسبقاً لهذه السنة — حماية تلقائية للمستحقات المسددة والجزئية"
        size="md"
      >
        {feeImpactConfirm && (
          <form onSubmit={handleConfirmSafeFeeUpdate} className="space-y-4 text-xs">
            {feeChangeError && (
              <div className="p-3 rounded-xl bg-[#DC5555]/10 border border-[#DC5555]/25 text-[#B83838] font-semibold">
                {feeChangeError}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5 p-3 rounded-xl bg-[#F8FAFC] border border-slate-200">
              <div>
                المحمية (مسددة / جزئية):{' '}
                <strong className="text-[#127C51] tabular-nums">
                  {feeImpactConfirm.impact.paidDuesCount + feeImpactConfirm.impact.partialDuesCount}
                </strong>
              </div>
              <div>
                غير مسددة بالكامل:{' '}
                <strong className="text-[#B83838] tabular-nums">
                  {feeImpactConfirm.impact.unpaidDuesCount}
                </strong>
              </div>
            </div>

            <div className="space-y-2">
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="settingsFeeApplyScope"
                  checked={!applyToUnpaidDues}
                  onChange={() => setApplyToUnpaidDues(false)}
                  className="mt-0.5 accent-[#2878C8]"
                />
                <span>الاحتفاظ بجميع المستحقات القائمة كما هي (تطبيق التعديل مستقبلاً فقط).</span>
              </label>
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="settingsFeeApplyScope"
                  checked={applyToUnpaidDues}
                  onChange={() => setApplyToUnpaidDues(true)}
                  className="mt-0.5 accent-[#2878C8]"
                />
                <span>
                  تحديث المستحقات <strong>غير المسددة فقط</strong> ({feeImpactConfirm.impact.unpaidDuesCount}) مع حفظ القيمة الأصلية وتوثيق السبب.
                </span>
              </label>
            </div>

            {applyToUnpaidDues && feeImpactConfirm.impact.unpaidDuesCount > 0 && (
              <div>
                <label className="block text-xs font-bold text-[#172B45] mb-1">
                  سبب التعديل (مطلوب)
                </label>
                <input
                  type="text"
                  required
                  value={feeChangeReason}
                  onChange={(e) => setFeeChangeReason(e.target.value)}
                  placeholder="مثال: اعتماد تعديل رسوم السنة من مجلس الصندوق"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs focus:outline-none focus:border-[#2878C8]"
                />
              </div>
            )}

            <div className="pt-2 flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5">
              <button
                type="button"
                disabled={isSavingFees}
                onClick={() => setFeeImpactConfirm(null)}
                className="w-full sm:w-auto min-h-[44px] px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-sm font-semibold text-[#172B45] cursor-pointer disabled:opacity-50"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={isSavingFees}
                className="w-full sm:w-auto min-h-[44px] px-5 rounded-xl bg-[#2878C8] hover:bg-[#123B70] text-sm font-semibold text-white inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {isSavingFees && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>تأكيد الحفظ</span>
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
