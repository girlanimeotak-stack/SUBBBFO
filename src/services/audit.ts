import { AuditLog, AuditSection, AuditStatus } from '../types';
import { getRiyadhTodayIsoDate } from '../utils/ageEligibility';

export const AUDIT_SECTION_LABELS: Record<AuditSection, string> = {
  members: 'الأعضاء',
  groups: 'المجموعات',
  users: 'المستخدمون والصلاحيات',
  years: 'السنوات المالية',
  subscriptions: 'الاشتراكات والمستحقات',
  payments: 'المدفوعات',
  qittat: 'القطات',
  'marriage-aid': 'معونة الزواج',
  expenses: 'المصروفات',
  'cash-transactions': 'دفتر النقدية',
  settings: 'إعدادات النظام',
  backup: 'النسخ الاحتياطي والاستعادة',
  auth: 'المصادقة',
  system: 'النظام',
};

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  login: 'تسجيل دخول',
  login_failed: 'فشل تسجيل دخول',
  logout: 'تسجيل خروج',
  password_change_forced: 'تغيير كلمة مرور إجباري',
  password_changed: 'تغيير كلمة مرور',
  password_admin_reset: 'إعادة تعيين كلمة مرور (إداري)',
  password_change_password: 'تغيير كلمة المرور الحالية',
  password_self_request: 'طلب استعادة كلمة المرور',
  user_created: 'إنشاء مستخدم',
  user_updated: 'تحديث مستخدم',
  user_disabled: 'تعطيل مستخدم',
  user_enabled: 'تفعيل مستخدم',
  user_role_changed: 'تغيير دور مستخدم',
  group_created: 'إنشاء مجموعة',
  group_updated: 'تحديث مجموعة',
  group_archived: 'أرشفة مجموعة',
  group_restored: 'استعادة مجموعة',
  group_deleted: 'حذف مجموعة',
  group_leader_changed: 'تغيير رئيس المجموعة',
  member_created: 'إضافة عضو',
  member_updated: 'تحديث عضو',
  member_archived: 'أرشفة عضو',
  member_restored: 'تفعيل عضو',
  member_deleted: 'حذف عضو غير مرتبط',
  member_moved: 'نقل عضو',
  member_batch_moved: 'نقل جماعي للأعضاء',
  member_imported: 'استيراد أعضاء رسميين',
  year_config_added: 'إضافة سنة مالية',
  year_config_updated: 'تحديث سنة مالية',
  year_config_updated_safe: 'تحديث آمن لرسوم السنة',
  year_set_current: 'تعيين السنة الحالية',
  year_status_updated: 'تغيير حالة السنة المالية',
  subscription_updated: 'تحديث اشتراك',
  dues_created: 'إنشاء مستحقات',
  dues_adjusted: 'تصحيح/تعديل مستحقات غير مسددة',
  payment_created: 'تسجيل سداد',
  payment_updated: 'تحديث سداد',
  payment_recorded_atomic: 'تسجيل سداد موحد',
  payment_reversed_atomic: 'عكس سداد موحد',
  expense_created: 'إضافة مصروف',
  expense_updated: 'تحديث مصروف',
  expense_reversed_atomic: 'عكس مصروف',
  cash_transaction_created: 'إنشاء قيد في دفتر النقدية',
  cash_migration_executed: 'ترحيل عمليات نقدية تاريخية',
  qitta_created: 'إنشاء قطة',
  qitta_updated: 'تحديث قطة',
  qitta_cancelled: 'إلغاء قطة',
  qitta_payment_recorded: 'تسجيل دفعة قطة',
  qitta_payment_reversed: 'عكس دفعة قطة',
  marriage_aid_created: 'تسجيل معونة زواج',
  marriage_aid_reviewed: 'مراجعة معونة زواج',
  marriage_aid_disburse: 'اعتماد صرف معونة',
  marriage_aid_reversed: 'عكس صرف معونة',
  settings_updated: 'تحديث إعدادات النظام',
  custom_permission_created: 'إنشاء صلاحية مخصصة',
  custom_permission_updated: 'تعديل صلاحية مخصصة',
  custom_permission_deleted: 'حذف صلاحية مخصصة',
  custom_claims_synced: 'مزامنة الصلاحيات المخصصة',
  first_admin_bootstrap: 'تهيئة مدير أول',
  backup_created: 'إنشاء نسخة احتياطية مشفرة',
  restore_executed: 'تنفيذ استعادة نسخة احتياطية',
  restore_rolled_back: 'تراجع تلقائي عن استعادة',
  member_directory_synced: 'مزامنة دليل الأعضاء',
  report_exported: 'تصدير تقرير',
};

const SENSITIVE_AUDIT_KEYS = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'temporarypassword',
  'temppassword',
  'currentpassword',
  'newpassword',
  'backuppassword',
  'restorepassword',
  'token',
  'idtoken',
  'accesstoken',
  'refreshtoken',
  'secret',
  'apikey',
  'api_key',
  'sessions_revoked_at',
  'sessionsrevokedat',
  'ciphertext',
  'salt',
  'iv',
]);

export function sanitizeAuditValue(value: any, depth = 0): any {
  if (depth > 6) return '[عمق متجاوز]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object' && typeof value.toDate === 'function') {
    try {
      return value.toDate().toISOString();
    } catch {
      return null;
    }
  }
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => sanitizeAuditValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [key, val] of Object.entries(value)) {
      const normalizedKey = key.toLowerCase().replace(/[^a-z0-9_]/g, '');
      if (
        SENSITIVE_AUDIT_KEYS.has(normalizedKey) ||
        normalizedKey.includes('password') ||
        normalizedKey.includes('secret') ||
        normalizedKey.endsWith('token')
      ) {
        continue;
      }
      const cleaned = sanitizeAuditValue(val, depth + 1);
      if (cleaned !== undefined) {
        out[key] = cleaned;
      }
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 1000) {
    return `${value.slice(0, 997)}...`;
  }
  return value;
}

export function resolveAuditSection(
  action: string,
  targetEntityType?: string,
  explicitSection?: string
): AuditSection {
  if (explicitSection && explicitSection in AUDIT_SECTION_LABELS) {
    return explicitSection as AuditSection;
  }
  const a = (action || '').toLowerCase();
  const e = (targetEntityType || '').toLowerCase();

  if (a.startsWith('backup_') || a.startsWith('restore_') || e === 'backup') return 'backup';
  if (a.includes('settings') || a.includes('custom_perm') || e === 'fund_settings' || e === 'custom_permissions') {
    return 'settings';
  }
  if (a.includes('login') || a.includes('logout') || a.includes('password') || a.includes('auth')) return 'auth';
  if (a.startsWith('user_') || a.includes('qitta_manager') || a.includes('claims') || e === 'system_user' || e === 'system_users') {
    return 'users';
  }
  if (a.startsWith('group_') || e === 'groups') return 'groups';
  if (a.startsWith('member_') || e === 'members' || e === 'member_directory') return 'members';
  if (a.startsWith('year_') || e === 'year_configs') return 'years';
  if (a.startsWith('dues_') || a.startsWith('subscription_') || e === 'dues' || e === 'member_subscriptions') {
    return 'subscriptions';
  }
  if (a.startsWith('payment_') || e === 'payments') return 'payments';
  if (a.startsWith('qitta') || e === 'qittat' || e === 'qitta_payments') return 'qittat';
  if (a.startsWith('marriage_aid') || e === 'marriage_aids' || e === 'marriage_aid_disbursements') {
    return 'marriage-aid';
  }
  if (a.startsWith('expense') || e === 'expenses') return 'expenses';
  if (a.includes('cash') || e === 'cash_transactions') return 'cash-transactions';
  return 'system';
}

export interface BuildAuditLogInput {
  action: string;
  section?: AuditSection | string;
  performedByUid: string;
  performedByName: string;
  performedByRole: string;
  targetUserId?: string;
  targetEntityType?: string;
  targetEntityId?: string;
  description?: string;
  previousValues?: Record<string, any> | null;
  newValues?: Record<string, any> | null;
  reason?: string | null;
  businessDate?: string | null;
  status?: AuditStatus;
  details?: Record<string, any>;
}

export function buildAuditLogDocument(
  entry: BuildAuditLogInput,
  authenticatedActor?: { uid: string; name?: string; role?: string } | null
): Record<string, any> {
  const uid = authenticatedActor?.uid || entry.performedByUid;
  const actorName = (authenticatedActor?.name || entry.performedByName || 'مستخدم النظام').slice(0, 120);
  const actorRole = (authenticatedActor?.role || entry.performedByRole || 'غير محدد').slice(0, 64);
  const section = resolveAuditSection(entry.action, entry.targetEntityType, entry.section);
  const status: AuditStatus = entry.status === 'failure' ? 'failure' : 'success';

  const sanitizedDetails = (sanitizeAuditValue(entry.details ?? {}) as Record<string, any>) || {};
  const sanitizedPrevious = entry.previousValues
    ? ((sanitizeAuditValue(entry.previousValues) as Record<string, any>) || null)
    : null;
  const sanitizedNew = entry.newValues
    ? ((sanitizeAuditValue(entry.newValues) as Record<string, any>) || null)
    : null;

  const cleanReason = entry.reason ? String(entry.reason).trim().slice(0, 500) : null;
  const cleanBusinessDate = entry.businessDate ? String(entry.businessDate).trim().slice(0, 32) : null;
  const cleanDescription = entry.description
    ? String(entry.description).trim().slice(0, 1000)
    : '';

  return {
    action: String(entry.action).slice(0, 120),
    section,
    performedByUid: uid,
    performedByName: actorName,
    performedByRole: actorRole,
    targetUserId: entry.targetUserId ?? null,
    targetEntityType: entry.targetEntityType ?? null,
    targetEntityId: entry.targetEntityId ?? null,
    description: cleanDescription,
    previousValues: sanitizedPrevious,
    newValues: sanitizedNew,
    reason: cleanReason,
    businessDate: cleanBusinessDate,
    status,
    details: sanitizedDetails,
  };
}

export function auditLogFromFirestore(id: string, data: Record<string, any>): AuditLog {
  const rawTs = data.timestamp;
  let timestamp: Date;
  if (rawTs && typeof rawTs.toDate === 'function') {
    timestamp = rawTs.toDate();
  } else if (rawTs instanceof Date) {
    timestamp = rawTs;
  } else if (rawTs && typeof rawTs.seconds === 'number') {
    timestamp = new Date(rawTs.seconds * 1000);
  } else if (typeof rawTs === 'string' || typeof rawTs === 'number') {
    const d = new Date(rawTs);
    timestamp = Number.isNaN(d.getTime()) ? new Date() : d;
  } else {
    timestamp = new Date();
  }

  return {
    id,
    action: String(data.action ?? ''),
    section: resolveAuditSection(data.action ?? '', data.targetEntityType ?? undefined, data.section),
    performedByUid: String(data.performedByUid ?? data.performed_by_uid ?? ''),
    performedByName: String(data.performedByName ?? data.performed_by_name ?? 'غير معروف'),
    performedByRole: String(data.performedByRole ?? data.performed_by_role ?? 'غير معروف'),
    targetUserId: data.targetUserId ?? undefined,
    targetEntityType: data.targetEntityType ?? undefined,
    targetEntityId: data.targetEntityId ?? undefined,
    description: data.description || undefined,
    previousValues: data.previousValues ?? null,
    newValues: data.newValues ?? null,
    reason: data.reason ?? null,
    businessDate: data.businessDate ?? null,
    status: data.status === 'failure' ? 'failure' : 'success',
    details: (sanitizeAuditValue(data.details ?? {}) as Record<string, any>) ?? {},
    timestamp,
  };
}

export interface AuditLogFilterCriteria {
  search?: string;
  section?: string;
  action?: string;
  performedByUid?: string;
  status?: 'all' | AuditStatus;
  fromDate?: string;
  toDate?: string;
}

export function filterAuditLogs(logs: AuditLog[], criteria: AuditLogFilterCriteria): AuditLog[] {
  const q = (criteria.search ?? '').trim().toLowerCase();
  const fromDate = (criteria.fromDate ?? '').trim();
  const toDate = (criteria.toDate ?? '').trim();

  return logs.filter((log) => {
    const resolvedSection = resolveAuditSection(log.action, log.targetEntityType, log.section);
    if (criteria.section && criteria.section !== 'all' && resolvedSection !== criteria.section) {
      return false;
    }
    if (criteria.action && criteria.action !== 'all' && log.action !== criteria.action) {
      return false;
    }
    if (
      criteria.performedByUid &&
      criteria.performedByUid !== 'all' &&
      log.performedByUid !== criteria.performedByUid
    ) {
      return false;
    }
    if (criteria.status && criteria.status !== 'all' && (log.status ?? 'success') !== criteria.status) {
      return false;
    }

    if (fromDate || toDate) {
      const logDayRiyadh = getRiyadhTodayIsoDate(log.timestamp);
      if (fromDate && logDayRiyadh < fromDate) return false;
      if (toDate && logDayRiyadh > toDate) return false;
    }

    if (q) {
      const haystack = [
        log.action,
        resolvedSection,
        AUDIT_SECTION_LABELS[resolvedSection] ?? '',
        log.performedByName,
        log.performedByRole,
        log.targetEntityType ?? '',
        log.targetEntityId ?? '',
        log.description ?? '',
        log.reason ?? '',
        log.businessDate ?? '',
        JSON.stringify(log.details ?? {}),
        JSON.stringify(log.previousValues ?? {}),
        JSON.stringify(log.newValues ?? {}),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });
}
