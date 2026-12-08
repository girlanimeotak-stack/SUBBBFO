import {
  AuditLog,
  AuditSection,
  CashTransaction,
  Due,
  Expense,
  Group,
  MarriageAid,
  MarriageAidDisbursement,
  Member,
  MemberYearSubscription,
  PaymentRecord,
  SystemUser,
  YearConfig,
  YearStatus,
} from '../types';
import {
  AgeEligibilityDetails,
  calculateAgeDetails,
  getRiyadhTodayIsoDate,
  partitionMembersByAgeEligibility,
} from './ageEligibility';
import {
  ARABIC_MONTHS,
  buildCollectionPerformanceSeries,
  computeMemberYearTotals,
  fromHalalas,
  getDefaultActiveYear,
  isEffectivePayment,
  isFutureScheduledYear,
  toHalalas,
} from './formatters';
import {
  computeUnifiedFundBalance,
  isActiveExpense,
  UnifiedFundBalanceResult,
} from './fundBalance';
import {
  inferCalendarType,
  resolveYearStatus,
  summarizeCrossYearOverdue,
} from './financialYears';
import { computeMarriageAidPortfolioSummary } from './marriageAid';
import { canAccessPage } from '../services/rbac';
import { AUDIT_ACTION_LABELS, AUDIT_SECTION_LABELS, resolveAuditSection } from '../services/audit';

export type DashboardDatasetKey =
  | 'members'
  | 'groups'
  | 'yearConfigs'
  | 'subscriptions'
  | 'dues'
  | 'payments'
  | 'expenses'
  | 'marriageAids'
  | 'marriageAidDisbursements'
  | 'cashTransactions'
  | 'auditLogs';

export type DashboardLoadErrors = Partial<Record<DashboardDatasetKey, string>>;

export const DASHBOARD_DATASET_LABELS: Record<DashboardDatasetKey, string> = {
  members: 'الأعضاء',
  groups: 'المجموعات',
  yearConfigs: 'السنوات المالية',
  subscriptions: 'الاشتراكات',
  dues: 'المستحقات',
  payments: 'المدفوعات',
  expenses: 'المصروفات العامة',
  marriageAids: 'معونات الزواج',
  marriageAidDisbursements: 'سندات صرف معونة الزواج',
  cashTransactions: 'دفتر الحركات النقدية',
  auditLogs: 'سجل النشاط',
};

export type DashboardSectionStatus = 'loading' | 'error' | 'empty' | 'ready';

export type DashboardPeriodMode = 'year' | 'all' | 'range';

export interface DashboardFilter {
  mode: DashboardPeriodMode;
  selectedYear?: number;
  fromDate?: string;
  toDate?: string;
  /** Optional explicit group filter — rejected if a Group Leader requests another group. */
  requestedGroupId?: string;
}

export interface DashboardAnalyticsInput {
  currentUser: SystemUser | null | undefined;
  members: Member[];
  groups: Group[];
  yearConfigs: YearConfig[];
  dues: Due[];
  subscriptions: MemberYearSubscription[];
  payments: PaymentRecord[];
  expenses: Expense[];
  cashTransactions: CashTransaction[];
  marriageAids: MarriageAid[];
  marriageAidDisbursements: MarriageAidDisbursement[];
  auditLogs?: AuditLog[];
  filter: DashboardFilter;
  referenceDate?: Date | string;
  openingBalanceHalalas?: number;
  dataLoaded?: boolean;
  loadErrors?: DashboardLoadErrors;
}

export interface DashboardMemberStats {
  totalMembers: number;
  eligibleMembersCount: number;
  eligibleActiveCount: number;
  underageMembersCount: number;
  incompleteBirthDateCount: number;
  activeMembersCount: number;
  inactiveMembersCount: number;
  groupsCount: number;
  activeGroupsCount: number;
}

export interface DashboardDuesStats {
  source: 'dues' | 'subscriptions_legacy' | 'none';
  hasGeneratedDues: boolean;
  isFutureYear: boolean;
  foundingDueHalalas: number;
  foundingDue: number;
  foundingPaidHalalas: number;
  foundingPaid: number;
  foundingRemainingHalalas: number;
  foundingRemaining: number;
  monthlyDueHalalas: number;
  monthlyDue: number;
  monthlyPaidHalalas: number;
  monthlyPaid: number;
  monthlyRemainingHalalas: number;
  monthlyRemaining: number;
  totalDueHalalas: number;
  totalDue: number;
  totalPaidOnDuesHalalas: number;
  totalPaidOnDues: number;
  totalUnpaidRemainingHalalas: number;
  totalUnpaidRemaining: number;
  overdueInPeriodHalalas: number;
  overdueInPeriod: number;
  upcomingFutureRemainingHalalas: number;
  upcomingFutureRemaining: number;
  /** Arrears strictly from earlier non-future fiscal years before selectedYear (never carries over / duplicates). */
  priorYearsOverdueHalalas: number;
  priorYearsOverdue: number;
  priorYearsBreakdown: { year: number; remaining: number; duesCount: number }[];
  /** Total non-future unpaid overdue across all years (selected/current + prior). */
  allYearsTotalOverdueHalalas: number;
  allYearsTotalOverdue: number;
  duesRecordsCount: number;
  collectionRatePercent: number;
}

export interface DashboardPaymentsStats {
  periodCollectedHalalas: number;
  periodCollected: number;
  periodPaymentsCount: number;
  cumulativeCollectedHalalas: number;
  cumulativeCollected: number;
  cumulativePaymentsCount: number;
  /** Mutually exclusive counts across members who have dues in the selected period. */
  evaluatedMembersCount: number;
  fullyPaidMembersCount: number;
  partialPaidMembersCount: number;
  unpaidMembersCount: number;
  unpaidOverdueMembersCount: number;
  unpaidUpcomingMembersCount: number;
  /** Eligible active members who do not have generated dues in the selected year yet. */
  membersWithoutDuesCount: number;
  /** Count of members with non-upcoming remaining > 0 (partial + unpaidOverdue). */
  membersWithOverdueCount: number;
}

export interface DashboardExpensesStats {
  periodGeneralExpensesHalalas: number;
  periodGeneralExpenses: number;
  periodGeneralExpensesCount: number;
  periodMarriageAidDisbursedHalalas: number;
  periodMarriageAidDisbursed: number;
  periodMarriageAidDisbursementsCount: number;
  periodTotalActualExpensesHalalas: number;
  periodTotalActualExpenses: number;
  periodDisbursementOpsCount: number;
  cumulativeGeneralExpensesHalalas: number;
  cumulativeGeneralExpenses: number;
  cumulativeGeneralExpensesCount: number;
  cumulativeMarriageAidDisbursedHalalas: number;
  cumulativeMarriageAidDisbursed: number;
  cumulativeMarriageAidDisbursementsCount: number;
  cumulativeTotalActualExpensesHalalas: number;
  cumulativeTotalActualExpenses: number;
  cumulativeDisbursementOpsCount: number;
  /** Informational only — approved/remaining marriage aid NOT yet disbursed (never deducted from cash). */
  approvedUndisbursedMarriageAid: number;
}

export interface DashboardBalanceSummary {
  unified: UnifiedFundBalanceResult;
  openingBalance: number;
  currentBalance: number;
  currentBalanceHalalas: number;
  cumulativeIncome: number;
  cumulativeExpense: number;
  periodIncome: number;
  periodIncomeHalalas: number;
  periodExpense: number;
  periodExpenseHalalas: number;
  periodNetFlow: number;
  periodNetFlowHalalas: number;
  qittaExcludedCount: number;
  cashLedgerSynced: boolean;
}

export interface RevenueExpensePoint {
  key: string;
  label: string;
  revenue: number;
  generalExpenses: number;
  marriageAid: number;
  expenses: number;
  net: number;
}

export interface GroupDistributionItem {
  groupId: string;
  groupName: string;
  totalMembers: number;
  eligibleCount: number;
  underageCount: number;
  incompleteBirthDateCount: number;
  inactiveCount: number;
}

export interface OverdueByYearItem {
  year: number;
  yearStatus: YearStatus;
  foundingRemaining: number;
  monthlyRemaining: number;
  totalRemaining: number;
  totalRemainingHalalas: number;
  membersCount: number;
  duesCount: number;
}

export interface RecentActivityItem {
  id: string;
  source: 'audit_log' | 'group_payment' | 'group_member';
  action: string;
  title: string;
  description: string;
  actorName: string;
  section: AuditSection;
  sectionLabel: string;
  timestampIso: string;
  status: 'success' | 'failure';
  memberId?: string;
}

export interface RecentMemberItem {
  member: Member;
  addedDateIso: string;
  ageDetails: AgeEligibilityDetails;
}

export interface OverdueAlertItem {
  member: Member;
  remaining: number;
  remainingHalalas: number;
  totalDue: number;
  totalPaid: number;
  unpaidDuesCount: number;
  yearsLabel: string;
}

export interface RecentOutflowItem {
  id: string;
  kind: 'expense' | 'marriage_aid';
  title: string;
  subtitle: string;
  amount: number;
  date: string;
  year: number;
}

export interface DashboardAnalyticsDenied {
  authorized: false;
  reason: 'unauthenticated_or_inactive' | 'qitta_manager_blocked' | 'leader_unassigned' | 'cross_group_denied' | 'no_permission';
  message: string;
}

export interface DashboardAnalyticsReady {
  authorized: true;
  role: 'مدير الصندوق' | 'رئيس المجموعة';
  isGroupLeader: boolean;
  scopedGroupId: string | null;
  scopedGroupName: string | null;
  filter: {
    mode: DashboardPeriodMode;
    selectedYear: number | undefined;
    activeFiscalYear: number | undefined;
    fromDate: string;
    toDate: string;
    periodLabel: string;
  };
  availableYears: number[];
  activeYearConfig: YearConfig | undefined;
  sectionStatus: {
    members: DashboardSectionStatus;
    groups: DashboardSectionStatus;
    dues: DashboardSectionStatus;
    payments: DashboardSectionStatus;
    expenses: DashboardSectionStatus;
    balance: DashboardSectionStatus;
    overdueByYear: DashboardSectionStatus;
    activities: DashboardSectionStatus;
  };
  hasAnyError: boolean;
  hasPartialErrors: boolean;
  hasAnyFinancialData: boolean;
  failedSections: { key: DashboardDatasetKey; label: string; message: string }[];
  memberStats: DashboardMemberStats;
  duesStats: DashboardDuesStats;
  paymentsStats: DashboardPaymentsStats;
  /** Strictly null for Group Leader — never exposes fund-wide outflows. */
  expensesStats: DashboardExpensesStats | null;
  /** Strictly null for Group Leader — never exposes cumulative fund balance. */
  balanceSummary: DashboardBalanceSummary | null;
  revenueExpenseSeries: RevenueExpensePoint[];
  revenueExpenseGranularity: 'monthly' | 'yearly';
  collectionPerformanceSeries: { month: string; due: number; collected: number; rate: number }[];
  expenseCategories: { category: string; amount: number }[];
  groupDistribution: GroupDistributionItem[];
  overdueByYear: OverdueByYearItem[];
  recentPayments: PaymentRecord[];
  recentOutflows: RecentOutflowItem[];
  overdueAlerts: OverdueAlertItem[];
  recentlyAddedMembers: RecentMemberItem[];
  recentActivities: RecentActivityItem[];
}

export type DashboardAnalyticsResult = DashboardAnalyticsDenied | DashboardAnalyticsReady;

function deduplicateById<T extends { id: string }>(items: T[]): T[] {
  if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? items : [];
  const map = new Map<string, T>();
  for (const item of items) {
    if (item && item.id) {
      map.set(item.id, item);
    }
  }
  return Array.from(map.values());
}

function deduplicateSubscriptions(items: MemberYearSubscription[]): MemberYearSubscription[] {
  if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? items : [];
  const map = new Map<string, MemberYearSubscription>();
  for (const s of items) {
    if (s && s.memberId && Number.isFinite(s.year)) {
      map.set(`${s.memberId}_${s.year}`, s);
    }
  }
  return Array.from(map.values());
}

function isDateInRange(dateStr: string | undefined, fromDate: string, toDate: string): boolean {
  const clean = (dateStr || '').slice(0, 10);
  if (!clean) return false;
  if (fromDate && clean < fromDate) return false;
  if (toDate && clean > toDate) return false;
  return true;
}

function getLegacyDisbursedAidsWithoutVouchers(
  marriageAids: MarriageAid[],
  vouchers: MarriageAidDisbursement[]
): { aid: MarriageAid; amountHalalas: number; date: string; year: number }[] {
  const voucherAidIds = new Set(vouchers.map((v) => v.aidId));
  const result: { aid: MarriageAid; amountHalalas: number; date: string; year: number }[] = [];
  for (const aid of marriageAids) {
    if (voucherAidIds.has(aid.id)) continue;
    if (aid.status === 'مرفوضة' || aid.status === 'ملغاة') continue;
    let h = 0;
    if (typeof aid.disbursedAmount === 'number' && Number.isFinite(aid.disbursedAmount)) {
      h = Math.max(0, toHalalas(aid.disbursedAmount));
    } else if (aid.status === 'تم الصرف' || aid.status === 'صُرفت بالكامل') {
      h = Math.max(0, toHalalas(aid.amount));
    }
    if (h <= 0) continue;
    const rawDate =
      aid.lastDisbursementDate ||
      (aid.disbursementDate && aid.disbursementDate !== '—' ? aid.disbursementDate : aid.dueDate) ||
      '';
    const year = Number(rawDate.slice(0, 4)) || 0;
    result.push({ aid, amountHalalas: h, date: rawDate, year });
  }
  return result;
}

function getDueMonthIdx(due: Due): number {
  return Math.min(11, Math.max(0, Number(due.monthKey ?? 0)));
}

function toIsoTimestamp(value: unknown, fallbackDate?: string): string {
  if (!value) {
    return fallbackDate ? `${fallbackDate.slice(0, 10)}T00:00:00.000Z` : '';
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return `${trimmed}T00:00:00.000Z`;
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? trimmed : d.toISOString();
  }
  if (typeof (value as { toDate?: () => Date }).toDate === 'function') {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return '';
    }
  }
  if (typeof (value as { seconds?: number }).seconds === 'number') {
    return new Date((value as { seconds: number }).seconds * 1000).toISOString();
  }
  return '';
}

function matchesYearByDateOrFiscal(dateStr: string | undefined, itemYear: number, targetYear: number): number | null {
  const clean = (dateStr || '').slice(0, 10);
  if (clean.length >= 7) {
    const dateYear = Number(clean.slice(0, 4));
    const monthNum = Number(clean.slice(5, 7));
    if (monthNum >= 1 && monthNum <= 12) {
      if (dateYear === targetYear) return monthNum - 1;
      if (itemYear === targetYear) return monthNum - 1;
    }
  }
  return null;
}

/**
 * SINGLE CENTRALIZED, RBAC-ENFORCED DASHBOARD ANALYTICS ENGINE.
 * - Zero hardcoded numbers, zero mock data, zero synthetic dues generation.
 * - Reuses Task 9 `partitionMembersByAgeEligibility` & `calculateAgeDetails`.
 * - Reuses Task 7 `computeUnifiedFundBalance` for cumulative fund balance & yearly net flow.
 * - Reuses `summarizeCrossYearOverdue` and halala integer arithmetic.
 * - Strictly isolates Qitta (القطات) from fund totals and balances.
 * - Strictly enforces role boundaries at the data/service layer (never UI-only).
 */
export function computeDashboardAnalytics(
  input: DashboardAnalyticsInput
): DashboardAnalyticsResult {
  const {
    currentUser,
    referenceDate,
    openingBalanceHalalas = 0,
    dataLoaded = true,
    loadErrors = {},
  } = input;

  // ==================== 1. STRICT ROLE & SCOPE ENFORCEMENT ====================
  if (!currentUser || currentUser.status !== 'نشط') {
    return {
      authorized: false,
      reason: 'unauthenticated_or_inactive',
      message: 'الحساب غير نشط أو لم يتم تسجيل الدخول.',
    };
  }

  if (currentUser.role === 'مسؤول القطات') {
    return {
      authorized: false,
      reason: 'qitta_manager_blocked',
      message: 'صلاحيات مسؤول القطات محصورة في قسم القطات فقط ولا يُسمح بالوصول إلى لوحة التحكم.',
    };
  }

  if (currentUser.role === 'رئيس المجموعة') {
    if (!currentUser.groupId) {
      return {
        authorized: false,
        reason: 'leader_unassigned',
        message: 'حساب رئيس المجموعة غير مرتبط بمجموعة حالياً.',
      };
    }
    if (!canAccessPage(currentUser, 'dashboard')) {
      return {
        authorized: false,
        reason: 'no_permission',
        message: 'ليس لديك صلاحية للوصول إلى لوحة التحكم.',
      };
    }
    if (input.filter.requestedGroupId && input.filter.requestedGroupId !== currentUser.groupId) {
      return {
        authorized: false,
        reason: 'cross_group_denied',
        message: 'غير مصرح لرئيس المجموعة بالوصول إلى بيانات مجموعة أخرى.',
      };
    }
  } else if (currentUser.role !== 'مدير الصندوق') {
    return {
      authorized: false,
      reason: 'no_permission',
      message: 'ليس لديك صلاحية للوصول إلى لوحة التحكم.',
    };
  }

  const isGroupLeader = currentUser.role === 'رئيس المجموعة';
  const isFundManager = currentUser.role === 'مدير الصندوق';
  const scopedGroupId = isGroupLeader ? currentUser.groupId ?? null : (input.filter.requestedGroupId || null);

  // Deduplicate all incoming arrays by id so cache refreshes can never double-count records
  const allMembers = deduplicateById(input.members ?? []);
  const allGroups = deduplicateById(input.groups ?? []);
  const allYearConfigs = [...(input.yearConfigs ?? [])].sort((a, b) => b.year - a.year);
  const allDues = deduplicateById(input.dues ?? []);
  const allSubscriptions = deduplicateSubscriptions(input.subscriptions ?? []);
  const allPayments = deduplicateById(input.payments ?? []);

  // Admin-only collections are strictly emptied for Group Leader at data layer
  const allExpenses = isFundManager ? deduplicateById(input.expenses ?? []) : [];
  const allCashTransactions = isFundManager ? deduplicateById(input.cashTransactions ?? []) : [];
  const allMarriageAids = isFundManager ? deduplicateById(input.marriageAids ?? []) : [];
  const allMarriageAidDisbursements = isFundManager
    ? deduplicateById(input.marriageAidDisbursements ?? [])
    : [];
  const allAuditLogs = isFundManager ? deduplicateById(input.auditLogs ?? []) : [];

  // Scope members/groups/dues/subscriptions/payments
  const scopedGroups = scopedGroupId
    ? allGroups.filter((g) => g.id === scopedGroupId)
    : allGroups;
  const scopedMembers = scopedGroupId
    ? allMembers.filter((m) => m.groupId === scopedGroupId)
    : allMembers;
  const scopedMemberMap = new Map<string, Member>();
  for (const m of scopedMembers) scopedMemberMap.set(m.id, m);

  const scopedDues = scopedGroupId
    ? allDues.filter((d) => scopedMemberMap.has(d.memberId))
    : allDues;
  const scopedSubscriptions = scopedGroupId
    ? allSubscriptions.filter((s) => scopedMemberMap.has(s.memberId))
    : allSubscriptions;
  const effectiveScopedPayments = (
    scopedGroupId
      ? allPayments.filter((p) => scopedMemberMap.has(p.memberId))
      : allPayments
  ).filter(isEffectivePayment);

  const activeExpenses = allExpenses.filter(isActiveExpense);
  const activeAidVouchers = allMarriageAidDisbursements.filter(
    (d) => d.entryType === 'disbursement' && !d.isReversed
  );
  const legacyDisbursedAids = getLegacyDisbursedAidsWithoutVouchers(
    allMarriageAids,
    allMarriageAidDisbursements
  );

  const scopedGroupName = scopedGroupId
    ? scopedGroups[0]?.name || (isGroupLeader ? currentUser.groupName : null)
    : null;

  // ==================== 2. DYNAMIC AVAILABLE YEARS & FILTER RESOLUTION ====================
  const yearsSet = new Set<number>();
  for (const y of allYearConfigs) if (Number.isInteger(y.year) && y.year > 0) yearsSet.add(y.year);
  for (const d of scopedDues) if (Number.isInteger(d.year) && d.year > 0) yearsSet.add(d.year);
  for (const p of effectiveScopedPayments) if (Number.isInteger(p.year) && p.year > 0) yearsSet.add(p.year);
  if (isFundManager) {
    for (const e of activeExpenses) if (Number.isInteger(e.year) && e.year > 0) yearsSet.add(e.year);
    for (const v of activeAidVouchers) {
      const yr = Number((v.disbursementDate || '').slice(0, 4));
      if (Number.isInteger(yr) && yr > 0) yearsSet.add(yr);
    }
    for (const l of legacyDisbursedAids) {
      if (Number.isInteger(l.year) && l.year > 0) yearsSet.add(l.year);
    }
  }
  const availableYears = Array.from(yearsSet).sort((a, b) => b - a);
  const activeFiscalYear =
    allYearConfigs.length > 0
      ? getDefaultActiveYear(allYearConfigs)
      : availableYears[0];

  const mode: DashboardPeriodMode = input.filter.mode ?? 'year';
  const rawSelectedYear = input.filter.selectedYear;
  const selectedYear =
    rawSelectedYear !== undefined && Number.isInteger(rawSelectedYear)
      ? rawSelectedYear
      : activeFiscalYear;

  const fromDate = (input.filter.fromDate ?? '').trim();
  const toDate = (input.filter.toDate ?? '').trim();

  const activeYearConfig =
    selectedYear !== undefined
      ? allYearConfigs.find((y) => y.year === selectedYear)
      : undefined;

  const periodLabel =
    mode === 'all'
      ? 'جميع السنوات المسجلة'
      : mode === 'range'
        ? fromDate && toDate
          ? `${fromDate} ← ${toDate}`
          : fromDate
            ? `من ${fromDate}`
            : toDate
              ? `حتى ${toDate}`
              : 'نطاق تاريخي'
        : selectedYear !== undefined
          ? `السنة المالية ${selectedYear}`
          : 'لا توجد سنة محددة';

  // ==================== 3. LOAD ERROR & HEALTH CLASSIFICATION ====================
  const relevantKeys: DashboardDatasetKey[] = isGroupLeader
    ? ['members', 'groups', 'yearConfigs', 'dues', 'subscriptions', 'payments']
    : [
        'members',
        'groups',
        'yearConfigs',
        'dues',
        'subscriptions',
        'payments',
        'expenses',
        'marriageAids',
        'marriageAidDisbursements',
        'cashTransactions',
        'auditLogs',
      ];

  const failedSections = relevantKeys
    .filter((k) => Boolean(loadErrors[k]))
    .map((key) => ({
      key,
      label: DASHBOARD_DATASET_LABELS[key],
      message: loadErrors[key] || `تعذر تحميل ${DASHBOARD_DATASET_LABELS[key]}.`,
    }));

  const hasAnyError = failedSections.length > 0;
  const hasPartialErrors = hasAnyError && failedSections.length < relevantKeys.length;

  const balanceHasError = Boolean(
    loadErrors.payments ||
      loadErrors.expenses ||
      loadErrors.marriageAids ||
      loadErrors.marriageAidDisbursements ||
      loadErrors.cashTransactions
  );
  const expensesHasError = Boolean(
    loadErrors.expenses || loadErrors.marriageAids || loadErrors.marriageAidDisbursements
  );
  const duesHasError = Boolean(loadErrors.dues || loadErrors.yearConfigs);

  // ==================== 4. SECTION A: MEMBERS & AGE ELIGIBILITY ====================
  // Strictly uses Task 9 central engine: eligibleAge + underage + incompleteBirthDate === all.length
  const agePartition = partitionMembersByAgeEligibility(scopedMembers, referenceDate);
  const activeGroupsCount = scopedGroups.filter((g) => g.status !== 'مؤرشفة').length;

  const memberStats: DashboardMemberStats = {
    totalMembers: agePartition.all.length,
    eligibleMembersCount: agePartition.eligibleAge.length,
    eligibleActiveCount: agePartition.eligibleActive.length,
    underageMembersCount: agePartition.underage.length,
    incompleteBirthDateCount: agePartition.incompleteBirthDate.length,
    activeMembersCount: agePartition.all.length - agePartition.inactive.length,
    inactiveMembersCount: agePartition.inactive.length,
    groupsCount: scopedGroups.length,
    activeGroupsCount,
  };

  // ==================== 5. SECTION B: DUES & OVERDUE ====================
  const rangeStartYear = fromDate ? Number(fromDate.slice(0, 4)) : undefined;
  const rangeEndYear = toDate ? Number(toDate.slice(0, 4)) : undefined;

  const filterYearInPeriod = (yr: number): boolean => {
    if (mode === 'all') return true;
    if (mode === 'range') {
      if (rangeStartYear && yr < rangeStartYear) return false;
      if (rangeEndYear && yr > rangeEndYear) return false;
      return true;
    }
    return selectedYear !== undefined ? yr === selectedYear : true;
  };

  const periodDues = scopedDues.filter((d) => filterYearInPeriod(d.year));
  const periodSubs = scopedSubscriptions.filter((s) => filterYearInPeriod(s.year));

  const isSelectedFutureYear =
    mode === 'year' && selectedYear !== undefined
      ? isFutureScheduledYear(selectedYear, allYearConfigs)
      : false;

  let duesSource: DashboardDuesStats['source'] = 'none';
  let foundingDueH = 0;
  let foundingPaidH = 0;
  let foundingRemH = 0;
  let monthlyDueH = 0;
  let monthlyPaidH = 0;
  let monthlyRemH = 0;
  let overdueInPeriodH = 0;
  let upcomingFutureRemH = 0;

  // Track per-member totals strictly from real dues (or stored legacy subscriptions)
  const memberPeriodAgg = new Map<
    string,
    {
      dueH: number;
      paidH: number;
      remH: number;
      overdueRemH: number;
      upcomingRemH: number;
      unpaidDuesCount: number;
      years: Set<number>;
    }
  >();

  if (periodDues.length > 0) {
    duesSource = 'dues';
    for (const d of periodDues) {
      const dH = d.amountDueHalalas ?? toHalalas(d.amountDue);
      const pH = d.amountPaidHalalas ?? toHalalas(d.amountPaid);
      const rH = Math.max(0, d.amountRemainingHalalas ?? toHalalas(d.amountRemaining));
      const isDueFuture =
        d.status === 'upcoming' ||
        (isFutureScheduledYear(d.year, allYearConfigs) && pH === 0 && d.status !== 'overdue' && d.status !== 'partial');

      if (d.type === 'founding') {
        foundingDueH += dH;
        foundingPaidH += pH;
        foundingRemH += rH;
      } else {
        monthlyDueH += dH;
        monthlyPaidH += pH;
        monthlyRemH += rH;
      }

      if (rH > 0 && d.status !== 'paid') {
        if (isDueFuture) {
          upcomingFutureRemH += rH;
        } else {
          overdueInPeriodH += rH;
        }
      }

      const agg = memberPeriodAgg.get(d.memberId) ?? {
        dueH: 0,
        paidH: 0,
        remH: 0,
        overdueRemH: 0,
        upcomingRemH: 0,
        unpaidDuesCount: 0,
        years: new Set<number>(),
      };
      agg.dueH += dH;
      agg.paidH += pH;
      agg.remH += rH;
      if (rH > 0 && d.status !== 'paid') {
        agg.years.add(d.year);
        if (isDueFuture) {
          agg.upcomingRemH += rH;
        } else {
          agg.overdueRemH += rH;
          agg.unpaidDuesCount += 1;
        }
      }
      memberPeriodAgg.set(d.memberId, agg);
    }
  } else if (scopedDues.length === 0 && periodSubs.length > 0) {
    // Legacy compatibility ONLY when the entire `dues` collection is empty, using actual stored subscriptions
    duesSource = 'subscriptions_legacy';
    for (const sub of periodSubs) {
      const cfg = allYearConfigs.find((y) => y.year === sub.year);
      if (!cfg) continue;
      const totals = computeMemberYearTotals(sub, cfg, allYearConfigs);
      const fDue = toHalalas(totals.foundingDue);
      const fPaid = toHalalas(totals.foundingPaid);
      const fRem = toHalalas(totals.foundingRemaining);
      const mDue = toHalalas(totals.monthsDue);
      const mPaid = toHalalas(totals.monthsPaid);
      const mRem = toHalalas(totals.monthsRemaining);
      const rH = fRem + mRem;

      const futureYr = isFutureScheduledYear(sub.year, allYearConfigs);
      const hasExplicitOverdue =
        sub.months.some((m) => m === 'overdue' || m === 'partial') ||
        sub.foundingStatus === 'overdue' ||
        sub.foundingStatus === 'partial';
      const isSubFuture = futureYr && fPaid + mPaid === 0 && !hasExplicitOverdue;

      foundingDueH += fDue;
      foundingPaidH += fPaid;
      foundingRemH += fRem;
      monthlyDueH += mDue;
      monthlyPaidH += mPaid;
      monthlyRemH += mRem;

      if (rH > 0) {
        if (isSubFuture) upcomingFutureRemH += rH;
        else overdueInPeriodH += rH;
      }

      const agg = memberPeriodAgg.get(sub.memberId) ?? {
        dueH: 0,
        paidH: 0,
        remH: 0,
        overdueRemH: 0,
        upcomingRemH: 0,
        unpaidDuesCount: 0,
        years: new Set<number>(),
      };
      agg.dueH += fDue + mDue;
      agg.paidH += fPaid + mPaid;
      agg.remH += rH;
      if (rH > 0) {
        agg.years.add(sub.year);
        if (isSubFuture) {
          agg.upcomingRemH += rH;
        } else {
          agg.overdueRemH += rH;
          agg.unpaidDuesCount += totals.overdueMonthsCount + totals.partialMonthsCount + (fRem > 0 ? 1 : 0);
        }
      }
      memberPeriodAgg.set(sub.memberId, agg);
    }
  }

  const totalDueH = foundingDueH + monthlyDueH;
  const totalPaidOnDuesH = foundingPaidH + monthlyPaidH;
  const totalUnpaidRemainingH = foundingRemH + monthlyRemH;

  // Authoritative cross-year overdue breakdown (never duplicates or alters original year debt)
  const crossYearSummary = summarizeCrossYearOverdue({
    dues: scopedDues,
    yearConfigs: allYearConfigs,
    referenceYear: selectedYear ?? activeFiscalYear,
  });

  // Separate strictly EARLIER non-future years when viewing a specific selectedYear
  const priorYearsBreakdown =
    mode === 'year' && selectedYear !== undefined
      ? crossYearSummary.priorYearsBreakdown.filter((item) => {
          const sameCal = inferCalendarType(item.year) === inferCalendarType(selectedYear);
          return !sameCal || item.year < selectedYear;
        })
      : mode === 'all' && activeFiscalYear !== undefined
        ? summarizeCrossYearOverdue({
            dues: scopedDues,
            yearConfigs: allYearConfigs,
            referenceYear: activeFiscalYear,
          }).priorYearsBreakdown.filter((item) => {
            const sameCal = inferCalendarType(item.year) === inferCalendarType(activeFiscalYear);
            return !sameCal || item.year < activeFiscalYear;
          })
        : crossYearSummary.priorYearsBreakdown;

  const priorYearsOverdueH = priorYearsBreakdown.reduce(
    (sum, item) => sum + toHalalas(item.remaining),
    0
  );

  // Overdue by original fiscal year across ALL stored non-future dues
  const overdueYearMap = new Map<
    number,
    {
      foundingRemH: number;
      monthlyRemH: number;
      memberIds: Set<string>;
      duesCount: number;
    }
  >();

  for (const d of scopedDues) {
    const rH = Math.max(0, d.amountRemainingHalalas ?? toHalalas(d.amountRemaining));
    if (rH <= 0 || d.status === 'paid' || d.status === 'upcoming') continue;
    const cfg = allYearConfigs.find((y) => y.year === d.year);
    const status = resolveYearStatus(cfg, allYearConfigs);
    if (status === 'قادمة') continue;

    const entry = overdueYearMap.get(d.year) ?? {
      foundingRemH: 0,
      monthlyRemH: 0,
      memberIds: new Set<string>(),
      duesCount: 0,
    };
    if (d.type === 'founding') entry.foundingRemH += rH;
    else entry.monthlyRemH += rH;
    entry.memberIds.add(d.memberId);
    entry.duesCount += 1;
    overdueYearMap.set(d.year, entry);
  }

  const overdueByYear: OverdueByYearItem[] = Array.from(overdueYearMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([year, val]) => {
      const cfg = allYearConfigs.find((y) => y.year === year);
      const totalH = val.foundingRemH + val.monthlyRemH;
      return {
        year,
        yearStatus: resolveYearStatus(cfg, allYearConfigs),
        foundingRemaining: fromHalalas(val.foundingRemH),
        monthlyRemaining: fromHalalas(val.monthlyRemH),
        totalRemaining: fromHalalas(totalH),
        totalRemainingHalalas: totalH,
        membersCount: val.memberIds.size,
        duesCount: val.duesCount,
      };
    });

  const allYearsTotalOverdueH = overdueByYear.reduce(
    (sum, y) => sum + y.totalRemainingHalalas,
    0
  );

  const collectionRatePercent =
    totalDueH > 0 ? Math.min(100, Math.round((totalPaidOnDuesH / totalDueH) * 100)) : 0;

  const duesStats: DashboardDuesStats = {
    source: duesSource,
    hasGeneratedDues: periodDues.length > 0,
    isFutureYear: isSelectedFutureYear,
    foundingDueHalalas: foundingDueH,
    foundingDue: fromHalalas(foundingDueH),
    foundingPaidHalalas: foundingPaidH,
    foundingPaid: fromHalalas(foundingPaidH),
    foundingRemainingHalalas: foundingRemH,
    foundingRemaining: fromHalalas(foundingRemH),
    monthlyDueHalalas: monthlyDueH,
    monthlyDue: fromHalalas(monthlyDueH),
    monthlyPaidHalalas: monthlyPaidH,
    monthlyPaid: fromHalalas(monthlyPaidH),
    monthlyRemainingHalalas: monthlyRemH,
    monthlyRemaining: fromHalalas(monthlyRemH),
    totalDueHalalas: totalDueH,
    totalDue: fromHalalas(totalDueH),
    totalPaidOnDuesHalalas: totalPaidOnDuesH,
    totalPaidOnDues: fromHalalas(totalPaidOnDuesH),
    totalUnpaidRemainingHalalas: totalUnpaidRemainingH,
    totalUnpaidRemaining: fromHalalas(totalUnpaidRemainingH),
    overdueInPeriodHalalas: overdueInPeriodH,
    overdueInPeriod: fromHalalas(overdueInPeriodH),
    upcomingFutureRemainingHalalas: upcomingFutureRemH,
    upcomingFutureRemaining: fromHalalas(upcomingFutureRemH),
    priorYearsOverdueHalalas: priorYearsOverdueH,
    priorYearsOverdue: fromHalalas(priorYearsOverdueH),
    priorYearsBreakdown,
    allYearsTotalOverdueHalalas: allYearsTotalOverdueH,
    allYearsTotalOverdue: fromHalalas(allYearsTotalOverdueH),
    duesRecordsCount: periodDues.length,
    collectionRatePercent,
  };

  // ==================== 6. SECTION C: ACTUAL COLLECTED PAYMENTS ====================
  const periodPayments = effectiveScopedPayments.filter((p) => {
    if (mode === 'all') return true;
    if (mode === 'range') return isDateInRange(p.date, fromDate, toDate);
    return selectedYear !== undefined ? p.year === selectedYear : true;
  });

  const periodCollectedH = periodPayments.reduce((sum, p) => sum + toHalalas(p.amount), 0);
  const cumulativeCollectedH = effectiveScopedPayments.reduce(
    (sum, p) => sum + toHalalas(p.amount),
    0
  );

  // Mutually exclusive member payment status classification (ZERO double-counting!)
  let fullyPaidMembersCount = 0;
  let partialPaidMembersCount = 0;
  let unpaidOverdueMembersCount = 0;
  let unpaidUpcomingMembersCount = 0;

  for (const [, agg] of memberPeriodAgg.entries()) {
    if (agg.dueH > 0 && agg.remH === 0) {
      fullyPaidMembersCount += 1;
    } else if (agg.paidH > 0 && agg.remH > 0) {
      partialPaidMembersCount += 1;
    } else if (agg.remH > 0) {
      if (agg.overdueRemH > 0) {
        unpaidOverdueMembersCount += 1;
      } else {
        unpaidUpcomingMembersCount += 1;
      }
    }
  }

  const unpaidMembersCount = unpaidOverdueMembersCount + unpaidUpcomingMembersCount;
  const evaluatedMembersCount =
    fullyPaidMembersCount + partialPaidMembersCount + unpaidMembersCount;

  const membersWithoutDuesCount =
    mode === 'year'
      ? agePartition.eligibleActive.filter((m) => !memberPeriodAgg.has(m.id)).length
      : 0;

  const membersWithOverdueCount = Array.from(memberPeriodAgg.values()).filter(
    (agg) => agg.overdueRemH > 0
  ).length;

  const paymentsStats: DashboardPaymentsStats = {
    periodCollectedHalalas: periodCollectedH,
    periodCollected: fromHalalas(periodCollectedH),
    periodPaymentsCount: periodPayments.length,
    cumulativeCollectedHalalas: cumulativeCollectedH,
    cumulativeCollected: fromHalalas(cumulativeCollectedH),
    cumulativePaymentsCount: effectiveScopedPayments.length,
    evaluatedMembersCount,
    fullyPaidMembersCount,
    partialPaidMembersCount,
    unpaidMembersCount,
    unpaidOverdueMembersCount,
    unpaidUpcomingMembersCount,
    membersWithoutDuesCount,
    membersWithOverdueCount,
  };

  // ==================== 7. SECTION D & BALANCE (ADMIN ONLY) ====================
  let expensesStats: DashboardExpensesStats | null = null;
  let balanceSummary: DashboardBalanceSummary | null = null;
  let expenseCategories: { category: string; amount: number }[] = [];
  let recentOutflows: RecentOutflowItem[] = [];

  if (isFundManager) {
    // Always call the SINGLE CENTRALIZED SOURCE OF TRUTH from Task 7
    const unified = computeUnifiedFundBalance({
      payments: allPayments,
      expenses: allExpenses,
      cashTransactions: allCashTransactions,
      marriageAids: allMarriageAids,
      marriageAidDisbursements: allMarriageAidDisbursements,
      selectedYear,
      openingBalanceHalalas,
    });

    const periodGeneralExpensesList = activeExpenses.filter((e) => {
      if (mode === 'all') return true;
      if (mode === 'range') return isDateInRange(e.date, fromDate, toDate);
      return selectedYear !== undefined ? e.year === selectedYear : true;
    });

    const periodAidVouchers = activeAidVouchers.filter((v) => {
      if (mode === 'all') return true;
      if (mode === 'range') return isDateInRange(v.disbursementDate, fromDate, toDate);
      const yr = Number((v.disbursementDate || '').slice(0, 4));
      return selectedYear !== undefined ? yr === selectedYear : true;
    });

    const periodLegacyAids = legacyDisbursedAids.filter((l) => {
      if (mode === 'all') return true;
      if (mode === 'range') return isDateInRange(l.date, fromDate, toDate);
      return selectedYear !== undefined ? l.year === selectedYear : true;
    });

    const periodGenExpH =
      mode === 'year'
        ? unified.selectedYearExpensesHalalas
        : mode === 'all'
          ? unified.totalActiveExpensesHalalas
          : periodGeneralExpensesList.reduce((s, e) => s + toHalalas(e.amount), 0);

    const periodAidH =
      mode === 'year'
        ? unified.selectedYearMarriageAidDisbursedHalalas
        : mode === 'all'
          ? unified.totalMarriageAidDisbursedHalalas
          : periodAidVouchers.reduce((s, v) => s + (v.amountHalalas || toHalalas(v.amount)), 0) +
            periodLegacyAids.reduce((s, l) => s + l.amountHalalas, 0);

    const periodOtherCashNetH =
      mode === 'all'
        ? unified.otherCashNetHalalas
        : mode === 'range'
          ? allCashTransactions
              .filter(
                (t) =>
                  t.category === 'other' &&
                  t.sourceType !== 'qitta' &&
                  isDateInRange(t.date, fromDate, toDate)
              )
              .reduce((s, t) => {
                const h = t.amountHalalas ?? toHalalas(t.amount);
                return s + (t.direction === 'income' ? h : -h);
              }, 0)
          : 0;

    const periodIncomeH =
      mode === 'year'
        ? unified.selectedYearIncomeHalalas
        : mode === 'all'
          ? unified.totalActualIncomeHalalas
          : periodCollectedH + (periodOtherCashNetH > 0 ? periodOtherCashNetH : 0);

    const periodTotalExpH =
      mode === 'all'
        ? unified.totalActualExpenseHalalas
        : periodGenExpH + periodAidH + (periodOtherCashNetH < 0 ? Math.abs(periodOtherCashNetH) : 0);

    const periodNetFlowH =
      mode === 'year'
        ? unified.selectedYearNetFlowHalalas
        : periodIncomeH - periodTotalExpH;

    const aidPortfolio = computeMarriageAidPortfolioSummary(
      allMarriageAids,
      allMarriageAidDisbursements
    );

    const periodAidOpsCount = periodAidVouchers.length + periodLegacyAids.length;
    const cumulativeAidOpsCount = activeAidVouchers.length + legacyDisbursedAids.length;

    expensesStats = {
      periodGeneralExpensesHalalas: periodGenExpH,
      periodGeneralExpenses: fromHalalas(periodGenExpH),
      periodGeneralExpensesCount: periodGeneralExpensesList.length,
      periodMarriageAidDisbursedHalalas: periodAidH,
      periodMarriageAidDisbursed: fromHalalas(periodAidH),
      periodMarriageAidDisbursementsCount: periodAidOpsCount,
      periodTotalActualExpensesHalalas: periodTotalExpH,
      periodTotalActualExpenses: fromHalalas(periodTotalExpH),
      periodDisbursementOpsCount: periodGeneralExpensesList.length + periodAidOpsCount,
      cumulativeGeneralExpensesHalalas: unified.totalActiveExpensesHalalas,
      cumulativeGeneralExpenses: unified.totalActiveExpenses,
      cumulativeGeneralExpensesCount: activeExpenses.length,
      cumulativeMarriageAidDisbursedHalalas: unified.totalMarriageAidDisbursedHalalas,
      cumulativeMarriageAidDisbursed: unified.totalMarriageAidDisbursed,
      cumulativeMarriageAidDisbursementsCount: cumulativeAidOpsCount,
      cumulativeTotalActualExpensesHalalas: unified.totalActualExpenseHalalas,
      cumulativeTotalActualExpenses: unified.totalActualExpense,
      cumulativeDisbursementOpsCount: activeExpenses.length + cumulativeAidOpsCount,
      approvedUndisbursedMarriageAid: aidPortfolio.totalRemainingAmount,
    };

    balanceSummary = {
      unified,
      openingBalance: unified.openingBalance,
      currentBalance: unified.currentBalance,
      currentBalanceHalalas: unified.currentBalanceHalalas,
      cumulativeIncome: unified.totalActualIncome,
      cumulativeExpense: unified.totalActualExpense,
      periodIncome: fromHalalas(periodIncomeH),
      periodIncomeHalalas: periodIncomeH,
      periodExpense: fromHalalas(periodTotalExpH),
      periodExpenseHalalas: periodTotalExpH,
      periodNetFlow: fromHalalas(periodNetFlowH),
      periodNetFlowHalalas: periodNetFlowH,
      qittaExcludedCount: unified.cashLedgerQittaExcludedCount,
      cashLedgerSynced: unified.cashLedgerSynced,
    };

    // Expense categories (general expenses by category + separate actual marriage aid slice)
    const catMap = new Map<string, number>();
    for (const e of periodGeneralExpensesList) {
      const key = e.category || 'مصروفات أخرى';
      catMap.set(key, (catMap.get(key) ?? 0) + toHalalas(e.amount));
    }
    if (periodAidH > 0) {
      catMap.set('معونة الزواج (مصروف فعلياً)', (catMap.get('معونة الزواج (مصروف فعلياً)') ?? 0) + periodAidH);
    }
    expenseCategories = Array.from(catMap.entries())
      .map(([category, amountH]) => ({ category, amount: fromHalalas(amountH) }))
      .sort((a, b) => b.amount - a.amount);

    // Recent outflows (general expenses + actual marriage aid disbursements)
    const combinedOutflows: RecentOutflowItem[] = [
      ...periodGeneralExpensesList.map((e) => ({
        id: `exp-${e.id}`,
        kind: 'expense' as const,
        title: e.title,
        subtitle: e.category || 'مصروف عام',
        amount: e.amount,
        date: e.date || '',
        year: e.year,
      })),
      ...periodAidVouchers.map((v) => ({
        id: `mad-${v.id}`,
        kind: 'marriage_aid' as const,
        title: `معونة زواج: ${v.memberNameSnapshot}`,
        subtitle: `سند ${v.voucherNumber}`,
        amount: fromHalalas(v.amountHalalas || toHalalas(v.amount)),
        date: v.disbursementDate || '',
        year: Number((v.disbursementDate || '').slice(0, 4)) || selectedYear || 0,
      })),
      ...periodLegacyAids.map((l) => ({
        id: `mal-${l.aid.id}`,
        kind: 'marriage_aid' as const,
        title: `معونة زواج: ${l.aid.memberName}`,
        subtitle: 'صرف تاريخي موثق',
        amount: fromHalalas(l.amountHalalas),
        date: l.date || '',
        year: l.year,
      })),
    ];
    recentOutflows = combinedOutflows.sort((a, b) => b.date.localeCompare(a.date));
  }

  // ==================== 8. CHARTS: REVENUE/EXPENSE & COLLECTION PERFORMANCE ====================
  const useYearlyGranularity =
    mode === 'all' ||
    (mode === 'range' && Boolean(rangeStartYear && rangeEndYear && rangeStartYear !== rangeEndYear));

  let revenueExpenseSeries: RevenueExpensePoint[] = [];
  if (useYearlyGranularity) {
    const ascYears = [...availableYears]
      .filter((y) => filterYearInPeriod(y))
      .sort((a, b) => a - b);

    revenueExpenseSeries = ascYears.map((yr) => {
      const revH = periodPayments
        .filter((p) => p.year === yr)
        .reduce((s, p) => s + toHalalas(p.amount), 0);
      const genExpH = isFundManager
        ? activeExpenses
            .filter((e) => e.year === yr && (mode !== 'range' || isDateInRange(e.date, fromDate, toDate)))
            .reduce((s, e) => s + toHalalas(e.amount), 0)
        : 0;
      const aidH = isFundManager
        ? activeAidVouchers
            .filter(
              (v) =>
                Number((v.disbursementDate || '').slice(0, 4)) === yr &&
                (mode !== 'range' || isDateInRange(v.disbursementDate, fromDate, toDate))
            )
            .reduce((s, v) => s + (v.amountHalalas || toHalalas(v.amount)), 0) +
          legacyDisbursedAids
            .filter((l) => l.year === yr && (mode !== 'range' || isDateInRange(l.date, fromDate, toDate)))
            .reduce((s, l) => s + l.amountHalalas, 0)
        : 0;
      const expH = genExpH + aidH;
      return {
        key: String(yr),
        label: String(yr),
        revenue: fromHalalas(revH),
        generalExpenses: fromHalalas(genExpH),
        marriageAid: fromHalalas(aidH),
        expenses: fromHalalas(expH),
        net: fromHalalas(revH - expH),
      };
    });
  } else {
    const chartYear = selectedYear ?? rangeStartYear ?? activeFiscalYear;
    if (chartYear !== undefined) {
      revenueExpenseSeries = ARABIC_MONTHS.map((month, idx) => {
        const revH = periodPayments
          .filter((p) => matchesYearByDateOrFiscal(p.date, p.year, chartYear) === idx)
          .reduce((s, p) => s + toHalalas(p.amount), 0);

        const genExpH = isFundManager
          ? activeExpenses
              .filter(
                (e) =>
                  (mode !== 'range' || isDateInRange(e.date, fromDate, toDate)) &&
                  matchesYearByDateOrFiscal(e.date, e.year, chartYear) === idx
              )
              .reduce((s, e) => s + toHalalas(e.amount), 0)
          : 0;

        const aidH = isFundManager
          ? activeAidVouchers
              .filter(
                (v) =>
                  (mode !== 'range' || isDateInRange(v.disbursementDate, fromDate, toDate)) &&
                  matchesYearByDateOrFiscal(
                    v.disbursementDate,
                    Number((v.disbursementDate || '').slice(0, 4)) || 0,
                    chartYear
                  ) === idx
              )
              .reduce((s, v) => s + (v.amountHalalas || toHalalas(v.amount)), 0) +
            legacyDisbursedAids
              .filter(
                (l) =>
                  (mode !== 'range' || isDateInRange(l.date, fromDate, toDate)) &&
                  matchesYearByDateOrFiscal(l.date, l.year, chartYear) === idx
              )
              .reduce((s, l) => s + l.amountHalalas, 0)
          : 0;

        const expH = genExpH + aidH;
        return {
          key: `${chartYear}-${String(idx + 1).padStart(2, '0')}`,
          label: month,
          revenue: fromHalalas(revH),
          generalExpenses: fromHalalas(genExpH),
          marriageAid: fromHalalas(aidH),
          expenses: fromHalalas(expH),
          net: fromHalalas(revH - expH),
        };
      });
    }
  }

  // Monthly collection performance from real `dues` when available (else legacy helper)
  const perfYear = selectedYear ?? activeFiscalYear;
  let collectionPerformanceSeries: { month: string; due: number; collected: number; rate: number }[] = [];
  if (perfYear !== undefined) {
    const perfYearDues = scopedDues.filter((d) => d.year === perfYear && d.type === 'monthly');
    if (perfYearDues.length > 0) {
      collectionPerformanceSeries = ARABIC_MONTHS.map((month, idx) => {
        const monthDues = perfYearDues.filter((d) => getDueMonthIdx(d) === idx && d.status !== 'upcoming');
        const dueH = monthDues.reduce((s, d) => s + (d.amountDueHalalas ?? toHalalas(d.amountDue)), 0);
        const paidH = monthDues.reduce((s, d) => s + (d.amountPaidHalalas ?? toHalalas(d.amountPaid)), 0);
        const rate = dueH > 0 ? Math.min(100, Math.round((paidH / dueH) * 100)) : 0;
        return {
          month,
          due: fromHalalas(dueH),
          collected: fromHalalas(paidH),
          rate,
        };
      });
    } else if (scopedDues.length === 0 && scopedSubscriptions.some((s) => s.year === perfYear)) {
      collectionPerformanceSeries = buildCollectionPerformanceSeries(
        scopedMembers,
        effectiveScopedPayments,
        scopedSubscriptions,
        allYearConfigs,
        perfYear
      );
    } else {
      collectionPerformanceSeries = ARABIC_MONTHS.map((month) => ({
        month,
        due: 0,
        collected: 0,
        rate: 0,
      }));
    }
  }

  // ==================== 9. GROUP DISTRIBUTION (ALL AGES + ELIGIBILITY SPLIT) ====================
  const groupDistMap = new Map<string, GroupDistributionItem>();
  for (const g of scopedGroups) {
    groupDistMap.set(g.id, {
      groupId: g.id,
      groupName: g.name,
      totalMembers: 0,
      eligibleCount: 0,
      underageCount: 0,
      incompleteBirthDateCount: 0,
      inactiveCount: 0,
    });
  }

  for (const m of scopedMembers) {
    const key = m.groupId && groupDistMap.has(m.groupId) ? m.groupId : '__unassigned__';
    let item = groupDistMap.get(key);
    if (!item) {
      item = {
        groupId: key,
        groupName: m.groupName || 'غير مرتبط بمجموعة',
        totalMembers: 0,
        eligibleCount: 0,
        underageCount: 0,
        incompleteBirthDateCount: 0,
        inactiveCount: 0,
      };
      groupDistMap.set(key, item);
    }
    item.totalMembers += 1;
    const age = calculateAgeDetails(m.birthDate, referenceDate);
    if (!age.valid) item.incompleteBirthDateCount += 1;
    else if (age.isEligible) item.eligibleCount += 1;
    else item.underageCount += 1;
    if (m.memberStatus !== 'نشط') item.inactiveCount += 1;
  }

  const groupDistribution = Array.from(groupDistMap.values()).sort(
    (a, b) => b.totalMembers - a.totalMembers || a.groupName.localeCompare(b.groupName, 'ar')
  );

  // ==================== 10. LISTS: PAYMENTS, OVERDUE ALERTS, RECENT MEMBERS, ACTIVITIES ====================
  const recentPayments = [...periodPayments].sort((a, b) => {
    const cmp = (b.date || '').localeCompare(a.date || '');
    if (cmp !== 0) return cmp;
    return (b.createdAt || '').localeCompare(a.createdAt || '');
  });

  const overdueAlerts: OverdueAlertItem[] = [];
  for (const [memberId, agg] of memberPeriodAgg.entries()) {
    if (agg.overdueRemH <= 0) continue;
    const member = scopedMemberMap.get(memberId);
    if (!member) continue;
    const sortedYears = Array.from(agg.years).sort((a, b) => a - b);
    overdueAlerts.push({
      member,
      remaining: fromHalalas(agg.overdueRemH),
      remainingHalalas: agg.overdueRemH,
      totalDue: fromHalalas(agg.dueH),
      totalPaid: fromHalalas(agg.paidH),
      unpaidDuesCount: agg.unpaidDuesCount,
      yearsLabel: sortedYears.join('، '),
    });
  }
  overdueAlerts.sort((a, b) => b.remainingHalalas - a.remainingHalalas);

  const recentlyAddedMembers: RecentMemberItem[] = [...scopedMembers]
    .map((member) => {
      const sortIso = toIsoTimestamp(member.createdAt, member.joinDate);
      const addedDateIso = member.joinDate || (sortIso ? getRiyadhTodayIsoDate(sortIso) : '');
      return {
        member,
        addedDateIso,
        sortIso,
        ageDetails: calculateAgeDetails(member.birthDate, referenceDate),
      };
    })
    .sort((a, b) => {
      const cmp = b.sortIso.localeCompare(a.sortIso);
      if (cmp !== 0) return cmp;
      return (b.member.serial ?? 0) - (a.member.serial ?? 0);
    })
    .map(({ member, addedDateIso, ageDetails }) => ({
      member,
      addedDateIso,
      ageDetails,
    }));

  // Recent activities: REAL audit_logs for Fund Manager; strictly group-scoped real activity for Group Leader
  let recentActivities: RecentActivityItem[] = [];
  if (isFundManager) {
    recentActivities = [...allAuditLogs]
      .map((log) => {
        const section = resolveAuditSection(log.action, log.targetEntityType, log.section);
        const title = AUDIT_ACTION_LABELS[log.action] || log.action || 'عملية في النظام';
        const timestampIso = toIsoTimestamp(log.timestamp, log.businessDate ?? undefined);
        return {
          id: log.id,
          source: 'audit_log' as const,
          action: log.action,
          title,
          description: log.description || title,
          actorName: log.performedByName || 'مستخدم النظام',
          section,
          sectionLabel: AUDIT_SECTION_LABELS[section] ?? 'النظام',
          timestampIso,
          status: log.status === 'failure' ? ('failure' as const) : ('success' as const),
        };
      })
      .filter((item) => {
        if (mode === 'range' && (fromDate || toDate)) {
          const day = item.timestampIso ? getRiyadhTodayIsoDate(item.timestampIso) : '';
          return isDateInRange(day, fromDate, toDate);
        }
        return true;
      })
      .sort((a, b) => b.timestampIso.localeCompare(a.timestampIso));
  } else {
    // Group Leader is forbidden by Firestore rules from reading `audit_logs`
    // Provide strictly real, own-group activity items derived from scoped payments & member joins
    const paymentActivities: RecentActivityItem[] = effectiveScopedPayments.map((p) => ({
      id: `gp-${p.id}`,
      source: 'group_payment',
      action: 'payment_recorded_atomic',
      title: 'تسجيل دفعة اشتراك',
      description: `سداد ${p.memberName} — ${p.monthsLabel || `سنة ${p.year}`} (${fromHalalas(toHalalas(p.amount))} ر.س)`,
      actorName: p.recordedByName || 'إدارة الصندوق',
      section: 'payments',
      sectionLabel: AUDIT_SECTION_LABELS.payments,
      timestampIso: toIsoTimestamp(p.createdAt, p.date),
      status: 'success',
      memberId: p.memberId,
    }));
    const memberActivities: RecentActivityItem[] = scopedMembers
      .filter((m) => Boolean(m.createdAt || m.joinDate))
      .map((m) => ({
        id: `gm-${m.id}`,
        source: 'group_member',
        action: 'member_created',
        title: 'إضافة عضو للمجموعة',
        description: `انضمام العضو ${m.name} إلى ${m.groupName || scopedGroupName || 'المجموعة'}`,
        actorName: 'إدارة الصندوق',
        section: 'members',
        sectionLabel: AUDIT_SECTION_LABELS.members,
        timestampIso: toIsoTimestamp(m.createdAt, m.joinDate),
        status: 'success',
        memberId: m.id,
      }));
    recentActivities = [...paymentActivities, ...memberActivities]
      .filter((item) => {
        if (mode === 'range' && (fromDate || toDate)) {
          const day = item.timestampIso ? getRiyadhTodayIsoDate(item.timestampIso) : '';
          return isDateInRange(day, fromDate, toDate);
        }
        return true;
      })
      .sort((a, b) => b.timestampIso.localeCompare(a.timestampIso));
  }

  // ==================== 11. SECTION STATUS MATRIX ====================
  const resolveStatus = (
    hasError: boolean,
    hasData: boolean
  ): DashboardSectionStatus => {
    if (!dataLoaded) return 'loading';
    if (hasError) return 'error';
    return hasData ? 'ready' : 'empty';
  };

  const hasAnyFinancialData =
    scopedDues.length > 0 ||
    effectiveScopedPayments.length > 0 ||
    (isFundManager &&
      (activeExpenses.length > 0 ||
        activeAidVouchers.length > 0 ||
        legacyDisbursedAids.length > 0 ||
        allCashTransactions.some((t) => t.category !== 'qitta' && t.sourceType !== 'qitta')));

  const sectionStatus: DashboardAnalyticsReady['sectionStatus'] = {
    members: resolveStatus(Boolean(loadErrors.members), scopedMembers.length > 0),
    groups: resolveStatus(Boolean(loadErrors.groups), scopedGroups.length > 0),
    dues: resolveStatus(duesHasError, duesSource !== 'none'),
    payments: resolveStatus(Boolean(loadErrors.payments), effectiveScopedPayments.length > 0),
    expenses: isFundManager
      ? resolveStatus(
          expensesHasError,
          activeExpenses.length > 0 || activeAidVouchers.length > 0 || legacyDisbursedAids.length > 0
        )
      : 'empty',
    balance: isFundManager
      ? resolveStatus(balanceHasError, hasAnyFinancialData)
      : 'empty',
    overdueByYear: resolveStatus(Boolean(loadErrors.dues), overdueByYear.length > 0),
    activities: isFundManager
      ? resolveStatus(Boolean(loadErrors.auditLogs), recentActivities.length > 0)
      : resolveStatus(Boolean(loadErrors.payments && loadErrors.members), recentActivities.length > 0),
  };

  return {
    authorized: true,
    role: currentUser.role,
    isGroupLeader,
    scopedGroupId,
    scopedGroupName,
    filter: {
      mode,
      selectedYear,
      activeFiscalYear,
      fromDate,
      toDate,
      periodLabel,
    },
    availableYears,
    activeYearConfig,
    sectionStatus,
    hasAnyError,
    hasPartialErrors,
    hasAnyFinancialData,
    failedSections,
    memberStats,
    duesStats,
    paymentsStats,
    expensesStats,
    balanceSummary,
    revenueExpenseSeries,
    revenueExpenseGranularity: useYearlyGranularity ? 'yearly' : 'monthly',
    collectionPerformanceSeries,
    expenseCategories,
    groupDistribution,
    overdueByYear,
    recentPayments,
    recentOutflows,
    overdueAlerts,
    recentlyAddedMembers,
    recentActivities,
  };
}
