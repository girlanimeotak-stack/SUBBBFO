import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DocumentSnapshot } from 'firebase/firestore';
import {
  Users,
  Wallet,
  AlertCircle,
  Landmark,
  Layers,
  CheckCircle2,
  Clock,
  ArrowUpLeft,
  ReceiptText,
  Coins,
  HeartHandshake,
  FileBarChart2,
  CalendarCheck,
  AlertOctagon,
  UserPlus,
  ClipboardList,
  ShieldAlert,
  RefreshCw,
  Activity,
  AlertTriangle,
  TrendingUp,
  TrendingDown,
  ChevronDown,
  CalendarRange,
  Info,
  Loader2,
} from 'lucide-react';
import {
  AuditLog,
  CashTransaction,
  Due,
  Expense,
  FundSettings,
  Group,
  MarriageAid,
  MarriageAidDisbursement,
  Member,
  MemberYearSubscription,
  PageId,
  PaymentRecord,
  SystemUser,
  YearConfig,
} from '../types';
import { PageHeader, Skeleton, StatusIndicator } from '../components/ui/SharedUI';
import {
  RevenueExpenseChart,
  SubscriptionDonutChart,
  ExpenseCategoryChart,
  CollectionPerformanceChart,
  GroupDistributionChart,
  OverdueByYearChart,
} from '../components/charts/DashboardCharts';
import {
  formatCurrency,
  formatDisplayDate,
  getDefaultActiveYear,
} from '../utils/formatters';
import {
  computeDashboardAnalytics,
  DashboardLoadErrors,
  DashboardPeriodMode,
  DashboardSectionStatus,
} from '../utils/dashboardAnalytics';
import { AuditLogFilterCriteria } from '../services/audit';

const LIST_PAGE_STEP = 5;
const ACTIVITY_PAGE_SIZE = 8;

function KpiErrorBlock({
  message,
  onRetry,
}: {
  message?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="mt-2 p-2.5 rounded-xl bg-[#DC5555]/8 border border-[#DC5555]/25 space-y-1.5">
      <div className="flex items-center gap-1.5 text-xs font-bold text-[#B83838]">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>تعذر تحميل البيانات</span>
      </div>
      {message && (
        <p className="text-[11px] text-[#7F1D1D] leading-relaxed">{message}</p>
      )}
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="text-[11px] font-semibold text-[#B83838] hover:underline inline-flex items-center gap-1 cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" />
          <span>إعادة المحاولة</span>
        </button>
      )}
    </div>
  );
}

function KpiSkeletonBody() {
  return (
    <div className="mt-2 space-y-2.5">
      <Skeleton className="h-7 w-2/3" />
      <Skeleton className="h-3 w-full" />
      <Skeleton className="h-3 w-4/5" />
    </div>
  );
}

export function DashboardPage({
  members,
  groups,
  yearConfigs,
  dues = [],
  subscriptions,
  payments,
  expenses,
  cashTransactions = [],
  marriageAids = [],
  marriageAidDisbursements = [],
  auditLogs = [],
  settings,
  dataLoaded = true,
  loadErrors = {},
  currentUser,
  onNavigate,
  onSelectMember,
  onRefreshData,
  onLoadAuditLogsPage,
}: {
  members: Member[];
  groups: Group[];
  yearConfigs: YearConfig[];
  dues?: Due[];
  subscriptions: MemberYearSubscription[];
  payments: PaymentRecord[];
  expenses: Expense[];
  cashTransactions?: CashTransaction[];
  marriageAids?: MarriageAid[];
  marriageAidDisbursements?: MarriageAidDisbursement[];
  auditLogs?: AuditLog[];
  settings?: FundSettings;
  dataLoaded?: boolean;
  loadErrors?: DashboardLoadErrors;
  currentUser: SystemUser;
  onNavigate: (page: PageId) => void;
  onSelectMember: (memberId: string) => void;
  onRefreshData?: () => Promise<void>;
  onLoadAuditLogsPage?: (options?: {
    pageSize?: number;
    cursor?: DocumentSnapshot | null;
    filters?: AuditLogFilterCriteria;
    append?: boolean;
    silent?: boolean;
  }) => Promise<{ logs: AuditLog[]; lastDoc: DocumentSnapshot | null; hasMore: boolean; error?: string }>;
}) {
  const isFundManager = currentUser.role === 'مدير الصندوق' && currentUser.status === 'نشط';
  const dateFormat = settings?.dateFormat ?? 'YYYY-MM-DD';

  // Read-only display filter state (NEVER alters active fiscal year or cumulative balance)
  const [periodMode, setPeriodMode] = useState<DashboardPeriodMode>('year');
  const [selectedYear, setSelectedYear] = useState<number | undefined>(() =>
    yearConfigs.length > 0 ? getDefaultActiveYear(yearConfigs) : undefined
  );
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const hasPickedYearRef = useRef(false);

  // Sync default year once yearConfigs load if user hasn't explicitly chosen a year
  useEffect(() => {
    if (!hasPickedYearRef.current && yearConfigs.length > 0) {
      setSelectedYear(getDefaultActiveYear(yearConfigs));
    }
  }, [yearConfigs]);

  // Manual refresh & lazy paginated recent audit logs (Fund Manager only)
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [recentLogs, setRecentLogs] = useState<AuditLog[]>(auditLogs);
  const [logsCursor, setLogsCursor] = useState<DocumentSnapshot | null>(null);
  const [logsHasMore, setLogsHasMore] = useState(false);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsLoadingMore, setLogsLoadingMore] = useState(false);
  const [logsError, setLogsError] = useState<string | undefined>(undefined);
  const hasLoadedInitialLogsRef = useRef(false);

  // Pagination limits for operational lists
  const [visiblePaymentsCount, setVisiblePaymentsCount] = useState(LIST_PAGE_STEP);
  const [visibleOutflowsCount, setVisibleOutflowsCount] = useState(LIST_PAGE_STEP);
  const [visibleOverdueCount, setVisibleOverdueCount] = useState(LIST_PAGE_STEP);
  const [visibleMembersCount, setVisibleMembersCount] = useState(LIST_PAGE_STEP);
  const [visibleLeaderActivitiesCount, setVisibleLeaderActivitiesCount] = useState(ACTIVITY_PAGE_SIZE);

  // Keep synced when parent auditLogs updates (e.g. after visiting AuditLogsPage or running mutations)
  useEffect(() => {
    if (auditLogs.length > 0) {
      setRecentLogs(auditLogs);
    }
  }, [auditLogs]);

  const fetchInitialAuditLogs = useCallback(async () => {
    if (!isFundManager || !onLoadAuditLogsPage) return;
    setLogsLoading(true);
    setLogsError(undefined);
    try {
      const res = await onLoadAuditLogsPage({
        pageSize: ACTIVITY_PAGE_SIZE,
        cursor: null,
        append: false,
        silent: true,
      });
      if (res.error) {
        setLogsError(res.error);
        return;
      }
      setRecentLogs(res.logs);
      setLogsCursor(res.lastDoc);
      setLogsHasMore(res.hasMore);
    } catch (err) {
      setLogsError(
        err instanceof Error ? err.message : 'تعذر تحميل آخر النشاطات من سجل التدقيق.'
      );
    } finally {
      setLogsLoading(false);
    }
  }, [isFundManager, onLoadAuditLogsPage]);

  // Lazy-load ONLY the latest 8 audit logs once data loads (never fetches all historical logs)
  useEffect(() => {
    if (isFundManager && dataLoaded && onLoadAuditLogsPage && !hasLoadedInitialLogsRef.current) {
      hasLoadedInitialLogsRef.current = true;
      void fetchInitialAuditLogs();
    }
  }, [isFundManager, dataLoaded, onLoadAuditLogsPage, fetchInitialAuditLogs]);

  // Refresh latest activities silently whenever primary domain record counts change (e.g. after payment/expense/member mutation)
  const mutationSignature = `${members.length}|${groups.length}|${payments.length}|${expenses.length}|${marriageAidDisbursements.length}|${dues.length}|${yearConfigs.length}`;
  const prevSignatureRef = useRef<string>(mutationSignature);
  useEffect(() => {
    if (
      isFundManager &&
      dataLoaded &&
      hasLoadedInitialLogsRef.current &&
      prevSignatureRef.current !== mutationSignature
    ) {
      prevSignatureRef.current = mutationSignature;
      void fetchInitialAuditLogs();
    } else {
      prevSignatureRef.current = mutationSignature;
    }
  }, [isFundManager, dataLoaded, mutationSignature, fetchInitialAuditLogs]);

  const handleLoadMoreLogs = async () => {
    if (!isFundManager || !onLoadAuditLogsPage || !logsCursor || logsLoadingMore) return;
    setLogsLoadingMore(true);
    try {
      const res = await onLoadAuditLogsPage({
        pageSize: ACTIVITY_PAGE_SIZE,
        cursor: logsCursor,
        append: true,
        silent: true,
      });
      if (res.error) {
        setLogsError(res.error);
        return;
      }
      setRecentLogs((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...res.logs.filter((x) => !seen.has(x.id))];
      });
      setLogsCursor(res.lastDoc);
      setLogsHasMore(res.hasMore);
    } catch (err) {
      setLogsError(
        err instanceof Error ? err.message : 'تعذر تحميل المزيد من النشاطات.'
      );
    } finally {
      setLogsLoadingMore(false);
    }
  };

  const handleManualRefresh = useCallback(async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      const tasks: Promise<unknown>[] = [];
      if (onRefreshData) tasks.push(onRefreshData());
      if (isFundManager && onLoadAuditLogsPage) tasks.push(fetchInitialAuditLogs());
      await Promise.all(tasks);
    } finally {
      setIsRefreshing(false);
    }
  }, [isRefreshing, onRefreshData, isFundManager, onLoadAuditLogsPage, fetchInitialAuditLogs]);

  const mergedLoadErrors: DashboardLoadErrors = useMemo(
    () => ({
      ...loadErrors,
      ...(logsError ? { auditLogs: logsError } : {}),
    }),
    [loadErrors, logsError]
  );

  // Single unified computation pass for ALL cards, charts, and lists
  const analytics = useMemo(
    () =>
      computeDashboardAnalytics({
        currentUser,
        members,
        groups,
        yearConfigs,
        dues,
        subscriptions,
        payments,
        expenses,
        cashTransactions,
        marriageAids,
        marriageAidDisbursements,
        auditLogs: isFundManager ? recentLogs : [],
        filter: {
          mode: periodMode,
          selectedYear,
          fromDate,
          toDate,
        },
        dataLoaded,
        loadErrors: mergedLoadErrors,
      }),
    [
      currentUser,
      members,
      groups,
      yearConfigs,
      dues,
      subscriptions,
      payments,
      expenses,
      cashTransactions,
      marriageAids,
      marriageAidDisbursements,
      isFundManager,
      recentLogs,
      periodMode,
      selectedYear,
      fromDate,
      toDate,
      dataLoaded,
      mergedLoadErrors,
    ]
  );

  // ==================== DEFENSE-IN-DEPTH NO-PERMISSION VIEW ====================
  if (!analytics.authorized) {
    const isQitta = analytics.reason === 'qitta_manager_blocked';
    return (
      <div className="bg-white rounded-2xl border border-[#DC5555]/25 p-6 sm:p-10 max-w-lg mx-auto my-8 text-center space-y-4 shadow-[0_1px_3px_rgba(18,59,112,0.04)]">
        <div className="w-12 h-12 rounded-2xl bg-[#DC5555]/10 text-[#B83838] flex items-center justify-center mx-auto">
          <ShieldAlert className="w-6 h-6" />
        </div>
        <h2 className="text-base sm:text-lg font-bold text-[#172B45]">
          غير مصرح بالوصول إلى لوحة التحكم
        </h2>
        <p className="text-xs sm:text-sm text-[#5A687A] leading-relaxed">{analytics.message}</p>
        {isQitta && (
          <button
            type="button"
            onClick={() => onNavigate('qittat')}
            className="min-h-[44px] px-5 rounded-xl bg-[#2878C8] hover:bg-[#123B70] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
          >
            <Coins className="w-4 h-4" />
            <span>الانتقال إلى قسم القطات</span>
          </button>
        )}
      </div>
    );
  }

  const {
    isGroupLeader,
    scopedGroupName,
    filter,
    availableYears,
    sectionStatus,
    hasAnyError,
    hasAnyFinancialData,
    failedSections,
    memberStats,
    duesStats,
    paymentsStats,
    expensesStats,
    balanceSummary,
    revenueExpenseSeries,
    revenueExpenseGranularity,
    collectionPerformanceSeries,
    expenseCategories,
    groupDistribution,
    overdueByYear,
    recentPayments,
    recentOutflows,
    overdueAlerts,
    recentlyAddedMembers,
    recentActivities,
  } = analytics;

  const isLoading = !dataLoaded;
  const activeFiscalYear = filter.activeFiscalYear;
  const effectiveYear = filter.selectedYear ?? activeFiscalYear;
  const priorAvailableYears = availableYears.filter(
    (y) => activeFiscalYear !== undefined && y !== activeFiscalYear
  );

  const revenueChartStatus: DashboardSectionStatus = isLoading
    ? 'loading'
    : loadErrors.payments || (!isGroupLeader && (loadErrors.expenses || loadErrors.marriageAidDisbursements))
      ? 'error'
      : 'ready';

  const activitiesSectionStatus: DashboardSectionStatus =
    isGroupLeader
      ? sectionStatus.activities
      : logsLoading && recentActivities.length === 0
        ? 'loading'
        : logsError
          ? 'error'
          : recentActivities.length === 0
            ? 'empty'
            : 'ready';

  const allShortcuts: {
    id: PageId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'members', label: 'الأعضاء', icon: Users },
    { id: 'subscriptions', label: 'الاشتراكات', icon: CalendarCheck },
    { id: 'payments', label: 'سجل السداد', icon: ReceiptText },
    { id: 'overdue', label: 'المتأخرات', icon: AlertOctagon },
    { id: 'qittat', label: 'القطات', icon: Coins },
    { id: 'marriage-aid', label: 'معونة الزواج', icon: HeartHandshake },
    { id: 'expenses', label: 'المصروفات', icon: Wallet },
    { id: 'reports', label: 'التقارير', icon: FileBarChart2 },
  ];
  const shortcuts = allShortcuts.filter((s) => currentUser.permissions.includes(s.id));

  const retryAction = onRefreshData ? () => void handleManualRefresh() : undefined;

  const displayedPayments = recentPayments.slice(0, visiblePaymentsCount);
  const displayedOutflows = recentOutflows.slice(0, visibleOutflowsCount);
  const displayedOverdue = overdueAlerts.slice(0, visibleOverdueCount);
  const displayedRecentMembers = recentlyAddedMembers.slice(0, visibleMembersCount);
  const displayedActivities = isGroupLeader
    ? recentActivities.slice(0, visibleLeaderActivitiesCount)
    : recentActivities;

  return (
    <div className="space-y-5 sm:space-y-6 pb-[max(1rem,env(safe-area-inset-bottom))] min-w-0">
      {/* Page Header */}
      <PageHeader
        title="لوحة التحكم الرئيسية"
        description={
          isGroupLeader
            ? `مرحباً ${currentUser.name} — ملخص فعلي لبيانات ${scopedGroupName || currentUser.groupName} فقط (عرض للقراءة فقط).`
            : 'ملخص مالي وإداري فوري لصندوق الإشراف مرتبط مباشرة بالمصادر المركزية المعتمدة ودفتر الحركات النقدية.'
        }
        action={
          <div className="w-full sm:w-auto flex flex-wrap items-center gap-2">
            {onRefreshData && (
              <button
                type="button"
                onClick={() => void handleManualRefresh()}
                disabled={isRefreshing}
                className="min-h-[44px] px-3 rounded-xl bg-white border border-slate-200 hover:border-[#2878C8] text-[#172B45] text-xs sm:text-sm font-semibold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                title="تحديث البيانات"
              >
                <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-[#2878C8]' : ''}`} />
                <span>تحديث</span>
              </button>
            )}
            {!isGroupLeader && (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('payments')}
                  className="flex-1 sm:flex-none min-h-[44px] px-3.5 rounded-xl bg-[#2878C8] hover:bg-[#123B70] text-white text-xs sm:text-sm font-semibold transition-colors inline-flex items-center justify-center whitespace-nowrap cursor-pointer"
                >
                  تسجيل سداد جديد
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('reports')}
                  className="flex-1 sm:flex-none min-h-[44px] px-3.5 rounded-xl bg-white border border-slate-200 hover:border-[#2878C8] text-[#172B45] text-xs sm:text-sm font-semibold transition-colors inline-flex items-center justify-center whitespace-nowrap cursor-pointer"
                >
                  التقارير المالية
                </button>
              </>
            )}
          </div>
        }
      />

      {/* Dynamic Year & Period Filter Bar (Read-only display filter) */}
      <div className="bg-white rounded-2xl border border-slate-200/85 p-3.5 sm:p-4 shadow-[0_1px_3px_rgba(18,59,112,0.04)] space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {activeFiscalYear !== undefined && (
              <button
                type="button"
                onClick={() => {
                  hasPickedYearRef.current = true;
                  setPeriodMode('year');
                  setSelectedYear(activeFiscalYear);
                }}
                className={`min-h-[40px] px-3.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                  periodMode === 'year' && effectiveYear === activeFiscalYear
                    ? 'bg-[#123B70] text-white border-[#123B70]'
                    : 'bg-[#F8FAFC] text-[#172B45] border-slate-200 hover:border-[#2878C8]'
                }`}
              >
                السنة الحالية ({activeFiscalYear})
              </button>
            )}

            <button
              type="button"
              onClick={() => setPeriodMode('all')}
              className={`min-h-[40px] px-3.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                periodMode === 'all'
                  ? 'bg-[#123B70] text-white border-[#123B70]'
                  : 'bg-[#F8FAFC] text-[#172B45] border-slate-200 hover:border-[#2878C8]'
              }`}
            >
              جميع السنوات
            </button>

            <button
              type="button"
              onClick={() => setPeriodMode('range')}
              className={`min-h-[40px] px-3.5 rounded-xl text-xs font-bold border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                periodMode === 'range'
                  ? 'bg-[#123B70] text-white border-[#123B70]'
                  : 'bg-[#F8FAFC] text-[#172B45] border-slate-200 hover:border-[#2878C8]'
              }`}
            >
              <CalendarRange className="w-3.5 h-3.5" />
              <span>نطاق تاريخي</span>
            </button>

            {availableYears.length > 0 && (
              <select
                value={effectiveYear ?? ''}
                onChange={(e) => {
                  hasPickedYearRef.current = true;
                  setSelectedYear(Number(e.target.value));
                  setPeriodMode('year');
                }}
                className="min-h-[40px] min-w-[155px] px-3 rounded-xl border border-slate-200 bg-white text-xs font-bold text-[#123B70] focus:outline-none focus:border-[#2878C8]"
                aria-label="اختيار السنة المالية"
              >
                {availableYears.map((yr) => {
                  const cfg = yearConfigs.find((c) => c.year === yr);
                  const tag =
                    yr === activeFiscalYear
                      ? ' — الحالية'
                      : cfg?.status === 'قادمة'
                        ? ' — قادمة'
                        : cfg?.status === 'مغلقة'
                          ? ' — سابقة'
                          : priorAvailableYears.includes(yr)
                            ? ' — سابقة'
                            : '';
                  return (
                    <option key={yr} value={yr}>
                      سنة {yr}
                      {tag}
                    </option>
                  );
                })}
              </select>
            )}
          </div>

          <p className="text-[11px] text-[#5A687A] leading-relaxed">
            {isGroupLeader
              ? `نطاق العرض: ${filter.periodLabel} · المجموعة: ${scopedGroupName || currentUser.groupName}`
              : 'فلتر العرض يحدّث الإحصائيات الدورية فقط ولا يغيّر السنة المعتمدة أو الرصيد التراكمي.'}
          </p>
        </div>

        {periodMode === 'range' && (
          <div className="pt-2.5 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
            <div>
              <label className="block text-[11px] font-semibold text-[#4A5568] mb-1">
                من تاريخ
              </label>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#4A5568] mb-1">
                إلى تاريخ
              </label>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-xs tabular-nums"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                setFromDate('');
                setToDate('');
              }}
              className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] hover:bg-slate-100 text-xs font-semibold text-[#4A5568] cursor-pointer"
            >
              مسح النطاق
            </button>
          </div>
        )}
      </div>

      {/* Partial / Complete Data Load Error Banner */}
      {hasAnyError && (
        <div
          role="alert"
          className="bg-[#DC5555]/8 border border-[#DC5555]/30 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-5 h-5 text-[#B83838] shrink-0 mt-0.5" />
            <div className="text-xs text-[#7F1D1D] space-y-1 min-w-0">
              <div className="font-bold text-[#B83838]">
                تعذر تحميل بعض أقسام لوحة التحكم ({failedSections.length})
              </div>
              <p className="leading-relaxed">
                الأقسام المتأثرة:{' '}
                <strong className="font-semibold">
                  {failedSections.map((s) => s.label).join('، ')}
                </strong>
                . تم إخفاء الإجماليات المعتمدة عليها منعاً لعرض أرقام مضللة أو أصفار غير حقيقية.
              </p>
            </div>
          </div>
          {retryAction && (
            <button
              type="button"
              onClick={retryAction}
              className="min-h-[40px] px-4 rounded-xl bg-[#B83838] hover:bg-[#991B1B] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>إعادة التحميل</span>
            </button>
          )}
        </div>
      )}

      {/* No Financial Data State (Genuine empty database, zero errors) */}
      {dataLoaded && !hasAnyError && !hasAnyFinancialData && (
        <div className="bg-[#EAF3FC]/70 border border-[#2878C8]/25 rounded-2xl p-4 flex items-start gap-2.5 text-xs text-[#123B70]">
          <Info className="w-4 h-4 text-[#2878C8] shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            <strong>لا توجد عمليات مالية مسجلة حتى الآن.</strong> الأرقام الظاهرة بصفر تعكس الحالة
            الفعلية لقاعدة البيانات وليست ناتجة عن خطأ في التحميل.
          </div>
        </div>
      )}

      {/* ==================== CENTRALIZED CUMULATIVE BALANCE (ADMIN ONLY) ==================== */}
      {!isGroupLeader && (
        <div className="bg-white rounded-2xl border border-[#123B70]/20 shadow-[0_2px_8px_rgba(18,59,112,0.06)] overflow-hidden">
          <div className="p-4 sm:p-6 bg-gradient-to-l from-[#123B70] to-[#1A4E8F] text-white">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#C8DEF6]">
                  <Landmark className="w-4 h-4 shrink-0" />
                  <span>الرصيد النقدي الحالي للصندوق (تراكمي لكامل تاريخ الصندوق)</span>
                </div>

                {sectionStatus.balance === 'loading' ? (
                  <div className="h-9 w-52 rounded-xl bg-white/15 animate-pulse mt-1" />
                ) : sectionStatus.balance === 'error' || !balanceSummary ? (
                  <div className="mt-2 p-3 rounded-xl bg-[#DC5555]/20 border border-white/25 text-xs text-white space-y-1.5 max-w-xl">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>تعذر احتساب الرصيد التراكمي بسبب عدم اكتمال تحميل أحد المصادر المالية.</span>
                    </div>
                    {retryAction && (
                      <button
                        type="button"
                        onClick={retryAction}
                        className="px-3 py-1 rounded-lg bg-white text-[#123B70] font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>إعادة التحميل</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="text-2xl sm:text-3xl lg:text-4xl font-bold tracking-tight tabular-nums font-display">
                      {formatCurrency(balanceSummary.currentBalance)}
                    </div>
                    <p className="text-[11px] sm:text-xs text-[#DCE9F8] leading-relaxed">
                      ثابت لا يتغير بتغيير فلتر السنة · مطابق لصفحة المصروفات ومعونة الزواج ودفتر الحركات النقدية · يستبعد القِطّات والمستحقات غير المحصلة.
                    </p>
                  </>
                )}
              </div>

              {sectionStatus.balance !== 'loading' &&
                sectionStatus.balance !== 'error' &&
                balanceSummary && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4 gap-2.5 text-xs shrink-0">
                    <div className="px-3 py-2 rounded-xl bg-white/10 border border-white/15">
                      <div className="text-[10px] text-[#C8DEF6]">الرصيد الافتتاحي</div>
                      <div className="font-bold tabular-nums mt-0.5">
                        {formatCurrency(balanceSummary.openingBalance)}
                      </div>
                    </div>
                    <div className="px-3 py-2 rounded-xl bg-white/10 border border-white/15">
                      <div className="text-[10px] text-[#A7F3D0]">إجمالي الإيرادات الفعلية</div>
                      <div className="font-bold tabular-nums mt-0.5 text-[#D1FAE5]">
                        +{formatCurrency(balanceSummary.cumulativeIncome)}
                      </div>
                    </div>
                    <div className="px-3 py-2 rounded-xl bg-white/10 border border-white/15">
                      <div className="text-[10px] text-[#FDE68A]">المصروفات العامة</div>
                      <div className="font-bold tabular-nums mt-0.5 text-[#FEF3C7]">
                        -{formatCurrency(balanceSummary.unified.totalActiveExpenses)}
                      </div>
                    </div>
                    <div className="px-3 py-2 rounded-xl bg-white/10 border border-white/15">
                      <div className="text-[10px] text-[#FECACA]">معونات الزواج المصروفة</div>
                      <div className="font-bold tabular-nums mt-0.5 text-[#FEE2E2]">
                        -{formatCurrency(balanceSummary.unified.totalMarriageAidDisbursed)}
                      </div>
                    </div>
                  </div>
                )}
            </div>
          </div>

          {/* Dedicated Separate Sub-Indicator: Selected Period / Year Net Flow */}
          <div className="px-4 sm:px-6 py-3 bg-[#F8FAFC] border-t border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
            {sectionStatus.balance === 'loading' ? (
              <Skeleton className="h-4 w-72" />
            ) : sectionStatus.balance === 'error' || !balanceSummary ? (
              <span className="text-[#B83838] font-medium">
                صافي حركة {filter.periodLabel}: غير متاح لحين اكتمال تحميل المصادر المالية.
              </span>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {balanceSummary.periodNetFlow >= 0 ? (
                    <TrendingUp className="w-4 h-4 text-[#127C51] shrink-0" />
                  ) : (
                    <TrendingDown className="w-4 h-4 text-[#B83838] shrink-0" />
                  )}
                  <span className="font-bold text-[#172B45]">
                    صافي حركة {filter.periodLabel} (فائض / عجز الفترة — منفصل عن الرصيد التراكمي):
                  </span>
                  <span
                    className={`font-bold tabular-nums px-2 py-0.5 rounded-lg border ${
                      balanceSummary.periodNetFlow >= 0
                        ? 'text-[#127C51] bg-[#16A36A]/10 border-[#16A36A]/20'
                        : 'text-[#B83838] bg-[#DC5555]/10 border-[#DC5555]/20'
                    }`}
                  >
                    {balanceSummary.periodNetFlow > 0 ? '+' : ''}
                    {formatCurrency(balanceSummary.periodNetFlow)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#5A687A] tabular-nums">
                  <span>إيرادات الفترة: {formatCurrency(balanceSummary.periodIncome)}</span>
                  <span>−</span>
                  <span>مصروفات الفترة: {formatCurrency(balanceSummary.periodExpense)}</span>
                  {currentUser.permissions.includes('cash-transactions') && (
                    <button
                      type="button"
                      onClick={() => onNavigate('cash-transactions')}
                      className="text-[#2878C8] hover:text-[#123B70] font-semibold inline-flex items-center gap-0.5 cursor-pointer"
                    >
                      <span>دفتر النقدية</span>
                      <ArrowUpLeft className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ==================== 4 CORE ANALYTICS CARDS (A, B, C, D) ==================== */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* CARD A: MEMBERS & AGE ELIGIBILITY (Task 9 Engine) */}
        <div className="bg-white rounded-2xl border border-slate-200/85 p-4 sm:p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)] flex flex-col justify-between min-w-0">
          <div>
            <div className="flex items-start justify-between gap-2.5">
              <div className="min-w-0">
                <p className="text-xs sm:text-sm font-bold text-[#172B45]">
                  {isGroupLeader ? 'أعضاء مجموعتك والأهلية' : 'إحصائيات الأعضاء والأهلية'}
                </p>
                <p className="text-[11px] text-[#5A687A] mt-0.5">
                  {isGroupLeader
                    ? scopedGroupName || currentUser.groupName
                    : `${memberStats.groupsCount} مجموعات مسجلة (النشطة: ${memberStats.activeGroupsCount})`}
                </p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[#123B70]/10 text-[#123B70] flex items-center justify-center shrink-0">
                <Users className="w-5 h-5" />
              </div>
            </div>

            {sectionStatus.members === 'loading' ? (
              <KpiSkeletonBody />
            ) : sectionStatus.members === 'error' ? (
              <KpiErrorBlock message={loadErrors.members} onRetry={retryAction} />
            ) : (
              <>
                <div className="mt-3 flex items-baseline gap-2">
                  <span className="text-2xl sm:text-3xl font-bold text-[#123B70] tabular-nums font-display">
                    {memberStats.totalMembers}
                  </span>
                  <span className="text-xs font-semibold text-[#4A5568]">
                    إجمالي الأعضاء المسجلين
                  </span>
                </div>

                <dl className="mt-3 pt-3 border-t border-slate-100 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#4A5568]">مؤهلون مالياً (15 سنة فأكثر)</dt>
                    <dd className="font-bold text-[#127C51] tabular-nums">
                      {memberStats.eligibleMembersCount}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#4A5568]">أعضاء دون 15 سنة</dt>
                    <dd className="font-bold text-[#9E5F11] tabular-nums">
                      {memberStats.underageMembersCount}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#4A5568]">تاريخ ميلاد غير مكتمل</dt>
                    <dd
                      className={`font-bold tabular-nums ${
                        memberStats.incompleteBirthDateCount > 0
                          ? 'text-[#B83838]'
                          : 'text-[#5A687A]'
                      }`}
                    >
                      {memberStats.incompleteBirthDateCount}
                    </dd>
                  </div>
                  {!isGroupLeader && (
                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                      <dt className="text-[#5A687A]">عدد المجموعات</dt>
                      <dd className="font-bold text-[#123B70] tabular-nums">
                        {sectionStatus.groups === 'error' ? 'تعذر التحميل' : memberStats.groupsCount}
                      </dd>
                    </div>
                  )}
                </dl>
              </>
            )}
          </div>

          {currentUser.permissions.includes('members') && (
            <button
              type="button"
              onClick={() => onNavigate('members')}
              className="mt-3 pt-2.5 border-t border-slate-100 w-full flex items-center justify-between text-xs font-semibold text-[#2878C8] hover:text-[#123B70] cursor-pointer"
            >
              <span>عرض سجل الأعضاء</span>
              <ArrowUpLeft className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* CARD B: DUES & ARREARS (Strictly separate from cash revenues) */}
        <div className="bg-white rounded-2xl border border-slate-200/85 p-4 sm:p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)] flex flex-col justify-between min-w-0">
          <div>
            <div className="flex items-start justify-between gap-2.5">
              <div className="min-w-0">
                <p className="text-xs sm:text-sm font-bold text-[#172B45]">
                  إجمالي المستحقات المالية
                </p>
                <p className="text-[11px] text-[#5A687A] mt-0.5 tabular-nums">
                  {filter.periodLabel} · ليست إيراداً نقدياً
                </p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[#EAF3FC] text-[#2878C8] flex items-center justify-center shrink-0">
                <ClipboardList className="w-5 h-5" />
              </div>
            </div>

            {sectionStatus.dues === 'loading' ? (
              <KpiSkeletonBody />
            ) : sectionStatus.dues === 'error' ? (
              <KpiErrorBlock
                message={loadErrors.dues || loadErrors.yearConfigs}
                onRetry={retryAction}
              />
            ) : (
              <>
                <div className="mt-3">
                  <span className="text-xl sm:text-2xl font-bold text-[#172B45] tabular-nums font-display break-words">
                    {formatCurrency(duesStats.totalDue)}
                  </span>
                  {duesStats.source === 'none' && (
                    <p className="text-[11px] text-[#5A687A] mt-0.5">
                      لم تُنشأ مستحقات لهذه الفترة بعد
                    </p>
                  )}
                </div>

                <dl className="mt-3 pt-3 border-t border-slate-100 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#4A5568]">رسوم التأسيس المستحقة</dt>
                    <dd className="font-semibold text-[#172B45] tabular-nums">
                      {formatCurrency(duesStats.foundingDue)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#4A5568]">الاشتراكات الشهرية المستحقة</dt>
                    <dd className="font-semibold text-[#172B45] tabular-nums">
                      {formatCurrency(duesStats.monthlyDue)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#4A5568]">المسدّد من المستحقات</dt>
                    <dd className="font-bold text-[#127C51] tabular-nums">
                      {formatCurrency(duesStats.totalPaidOnDues)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#4A5568]">
                      {duesStats.isFutureYear ? 'متبقٍ مجدول (مستقبلي)' : 'غير المسدّد (المتبقي)'}
                    </dt>
                    <dd
                      className={`font-bold tabular-nums ${
                        duesStats.overdueInPeriod > 0 ? 'text-[#B83838]' : 'text-[#5A687A]'
                      }`}
                    >
                      {formatCurrency(duesStats.totalUnpaidRemaining)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                    <dt className="text-[#B83838] font-medium">متأخرات السنوات السابقة</dt>
                    <dd className="font-bold text-[#B83838] tabular-nums">
                      {formatCurrency(duesStats.priorYearsOverdue)}
                    </dd>
                  </div>
                </dl>
              </>
            )}
          </div>

          {currentUser.permissions.includes('subscriptions') && (
            <button
              type="button"
              onClick={() => onNavigate('subscriptions')}
              className="mt-3 pt-2.5 border-t border-slate-100 w-full flex items-center justify-between text-xs font-semibold text-[#2878C8] hover:text-[#123B70] cursor-pointer"
            >
              <span>إدارة المستحقات والاشتراكات</span>
              <ArrowUpLeft className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* CARD C: ACTUAL COLLECTED PAYMENTS */}
        <div className="bg-white rounded-2xl border border-slate-200/85 p-4 sm:p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)] flex flex-col justify-between min-w-0">
          <div>
            <div className="flex items-start justify-between gap-2.5">
              <div className="min-w-0">
                <p className="text-xs sm:text-sm font-bold text-[#172B45]">
                  المبالغ المحصلة فعلياً
                </p>
                <p className="text-[11px] text-[#5A687A] mt-0.5 tabular-nums">
                  {filter.periodLabel} · من سجلات السداد الحقيقية
                </p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[#16A36A]/12 text-[#127C51] flex items-center justify-center shrink-0">
                <ReceiptText className="w-5 h-5" />
              </div>
            </div>

            {sectionStatus.payments === 'loading' ? (
              <KpiSkeletonBody />
            ) : sectionStatus.payments === 'error' ? (
              <KpiErrorBlock message={loadErrors.payments} onRetry={retryAction} />
            ) : (
              <>
                <div className="mt-3">
                  <span className="text-xl sm:text-2xl font-bold text-[#127C51] tabular-nums font-display break-words">
                    {formatCurrency(paymentsStats.periodCollected)}
                  </span>
                  <p className="text-[11px] text-[#5A687A] mt-0.5 tabular-nums">
                    التراكمي الكلي: <strong className="text-[#172B45]">{formatCurrency(paymentsStats.cumulativeCollected)}</strong> ({paymentsStats.cumulativePaymentsCount} دفعة)
                  </p>
                </div>

                <dl className="mt-3 pt-3 border-t border-slate-100 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#4A5568]">عدد دفعات الفترة</dt>
                    <dd className="font-bold text-[#123B70] tabular-nums">
                      {paymentsStats.periodPaymentsCount} دفعة
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#4A5568] inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#16A36A]" />
                      مسددون بالكامل
                    </dt>
                    <dd className="font-bold text-[#127C51] tabular-nums">
                      {paymentsStats.fullyPaidMembersCount} عضو
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#4A5568] inline-flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-[#E99A35]" />
                      سداد جزئي
                    </dt>
                    <dd className="font-bold text-[#9E5F11] tabular-nums">
                      {paymentsStats.partialPaidMembersCount} عضو
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#4A5568] inline-flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 text-[#DC5555]" />
                      لم يسددوا
                    </dt>
                    <dd className="font-bold text-[#B83838] tabular-nums">
                      {paymentsStats.unpaidMembersCount} عضو
                      {paymentsStats.unpaidUpcomingMembersCount > 0
                        ? ` (${paymentsStats.unpaidUpcomingMembersCount} مجدول)`
                        : ''}
                    </dd>
                  </div>
                </dl>
              </>
            )}
          </div>

          {currentUser.permissions.includes('payments') && (
            <button
              type="button"
              onClick={() => onNavigate('payments')}
              className="mt-3 pt-2.5 border-t border-slate-100 w-full flex items-center justify-between text-xs font-semibold text-[#127C51] hover:text-[#0E5F3E] cursor-pointer"
            >
              <span>فتح سجل السداد</span>
              <ArrowUpLeft className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* CARD D: ACTUAL EXPENSES & MARRIAGE AID (ADMIN) OR COLLECTION SUMMARY (GROUP LEADER) */}
        {!isGroupLeader ? (
          <div className="bg-white rounded-2xl border border-slate-200/85 p-4 sm:p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)] flex flex-col justify-between min-w-0">
            <div>
              <div className="flex items-start justify-between gap-2.5">
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-bold text-[#172B45]">
                    المصروفات الفعلية
                  </p>
                  <p className="text-[11px] text-[#5A687A] mt-0.5 tabular-nums">
                    {filter.periodLabel} · دون القطات أو غير المصروف
                  </p>
                </div>
                <div className="w-10 h-10 rounded-xl bg-[#DC5555]/12 text-[#B83838] flex items-center justify-center shrink-0">
                  <Wallet className="w-5 h-5" />
                </div>
              </div>

              {sectionStatus.expenses === 'loading' ? (
                <KpiSkeletonBody />
              ) : sectionStatus.expenses === 'error' || !expensesStats ? (
                <KpiErrorBlock
                  message={
                    loadErrors.expenses ||
                    loadErrors.marriageAids ||
                    loadErrors.marriageAidDisbursements
                  }
                  onRetry={retryAction}
                />
              ) : (
                <>
                  <div className="mt-3">
                    <span className="text-xl sm:text-2xl font-bold text-[#B83838] tabular-nums font-display break-words">
                      {formatCurrency(expensesStats.periodTotalActualExpenses)}
                    </span>
                    <p className="text-[11px] text-[#5A687A] mt-0.5 tabular-nums">
                      التراكمي الكلي: <strong className="text-[#172B45]">{formatCurrency(expensesStats.cumulativeTotalActualExpenses)}</strong> ({expensesStats.cumulativeDisbursementOpsCount} عملية)
                    </p>
                  </div>

                  <dl className="mt-3 pt-3 border-t border-slate-100 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[#4A5568]">مصروفات عامة مصروفة</dt>
                      <dd className="font-semibold text-[#172B45] tabular-nums">
                        {formatCurrency(expensesStats.periodGeneralExpenses)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[#4A5568]">معونات زواج مصروفة فعلياً</dt>
                      <dd className="font-semibold text-[#172B45] tabular-nums">
                        {formatCurrency(expensesStats.periodMarriageAidDisbursed)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[#4A5568]">عدد عمليات الصرف (الفترة)</dt>
                      <dd className="font-bold text-[#123B70] tabular-nums">
                        {expensesStats.periodDisbursementOpsCount} عملية
                      </dd>
                    </div>
                    {expensesStats.approvedUndisbursedMarriageAid > 0 && (
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100 text-[11px]">
                        <dt className="text-[#9E5F11]">معونات معتمدة غير مصروفة</dt>
                        <dd className="font-semibold text-[#9E5F11] tabular-nums">
                          {formatCurrency(expensesStats.approvedUndisbursedMarriageAid)}
                        </dd>
                      </div>
                    )}
                  </dl>
                </>
              )}
            </div>

            {currentUser.permissions.includes('expenses') && (
              <button
                type="button"
                onClick={() => onNavigate('expenses')}
                className="mt-3 pt-2.5 border-t border-slate-100 w-full flex items-center justify-between text-xs font-semibold text-[#B83838] hover:text-[#7F1D1D] cursor-pointer"
              >
                <span>إدارة المصروفات</span>
                <ArrowUpLeft className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        ) : (
          /* GROUP LEADER ONLY CARD — Strict group-only metrics, zero fund-wide data */
          <div className="bg-white rounded-2xl border border-slate-200/85 p-4 sm:p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)] flex flex-col justify-between min-w-0">
            <div>
              <div className="flex items-start justify-between gap-2.5">
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-bold text-[#172B45]">
                    التحصيل والمتأخرات (المجموعة)
                  </p>
                  <p className="text-[11px] text-[#5A687A] mt-0.5 truncate">
                    {scopedGroupName || currentUser.groupName} فقط
                  </p>
                </div>
                <div className="w-10 h-10 rounded-xl bg-[#E99A35]/15 text-[#9E5F11] flex items-center justify-center shrink-0">
                  <Layers className="w-5 h-5" />
                </div>
              </div>

              {sectionStatus.dues === 'loading' ? (
                <KpiSkeletonBody />
              ) : sectionStatus.dues === 'error' ? (
                <KpiErrorBlock message={loadErrors.dues} onRetry={retryAction} />
              ) : (
                <>
                  <div className="mt-3 flex items-baseline gap-2">
                    <span className="text-2xl sm:text-3xl font-bold text-[#123B70] tabular-nums font-display">
                      {duesStats.collectionRatePercent}%
                    </span>
                    <span className="text-xs font-semibold text-[#4A5568]">
                      نسبة سداد {filter.periodLabel}
                    </span>
                  </div>

                  <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden mt-2.5">
                    <div
                      className="h-full rounded-full bg-[#16A36A] transition-all duration-300"
                      style={{ width: `${duesStats.collectionRatePercent}%` }}
                    />
                  </div>

                  <dl className="mt-3 pt-3 border-t border-slate-100 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[#4A5568]">متأخرات الفترة المستحقة</dt>
                      <dd className="font-bold text-[#B83838] tabular-nums">
                        {formatCurrency(duesStats.overdueInPeriod)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[#4A5568]">إجمالي متأخرات كل السنوات</dt>
                      <dd className="font-bold text-[#B83838] tabular-nums">
                        {formatCurrency(duesStats.allYearsTotalOverdue)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[#4A5568]">أعضاء لديهم متبقي مستحق</dt>
                      <dd className="font-bold text-[#9E5F11] tabular-nums">
                        {paymentsStats.membersWithOverdueCount} عضو
                      </dd>
                    </div>
                  </dl>
                </>
              )}
            </div>

            {currentUser.permissions.includes('overdue') && (
              <button
                type="button"
                onClick={() => onNavigate('overdue')}
                className="mt-3 pt-2.5 border-t border-slate-100 w-full flex items-center justify-between text-xs font-semibold text-[#B83838] hover:text-[#7F1D1D] cursor-pointer"
              >
                <span>متابعة متأخرات المجموعة</span>
                <ArrowUpLeft className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Quick Shortcuts Strip */}
      {shortcuts.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-[0_1px_3px_rgba(18,59,112,0.04)]">
          <div className="text-xs font-bold text-[#4A5568] mb-3">اختصارات الأقسام</div>
          <div className="grid grid-cols-2 min-[420px]:grid-cols-4 lg:grid-cols-8 gap-2.5">
            {shortcuts.map((sc) => {
              const Icon = sc.icon;
              return (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => onNavigate(sc.id)}
                  className="h-full min-h-[68px] flex flex-col items-center justify-center gap-1.5 py-2.5 px-2 rounded-xl border border-slate-200/80 bg-[#F8FAFC] hover:bg-[#EAF3FC] hover:border-[#2878C8]/50 text-[#172B45] hover:text-[#123B70] transition-colors cursor-pointer"
                >
                  <Icon className="w-5 h-5 text-[#2878C8]" />
                  <span className="text-xs font-semibold whitespace-nowrap">{sc.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ==================== ANALYTICS CHARTS (A, B, C, D + Performance & Categories) ==================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5">
        {/* Chart A: Revenue & Actual Expenses (+ Net Flow) */}
        <div className="lg:col-span-7 min-w-0">
          <RevenueExpenseChart
            data={revenueExpenseSeries}
            periodLabel={filter.periodLabel}
            granularity={revenueExpenseGranularity}
            hideExpenses={isGroupLeader}
            status={revenueChartStatus}
            errorMessage={loadErrors.payments || loadErrors.expenses}
            onRetry={retryAction}
          />
        </div>

        {/* Chart B: Subscription Payment Status (Mutually Exclusive) */}
        <div className="lg:col-span-5 min-w-0">
          <SubscriptionDonutChart
            paidCount={paymentsStats.fullyPaidMembersCount}
            partialCount={paymentsStats.partialPaidMembersCount}
            overdueCount={paymentsStats.unpaidOverdueMembersCount}
            upcomingCount={paymentsStats.unpaidUpcomingMembersCount}
            periodLabel={filter.periodLabel}
            membersWithoutDuesCount={paymentsStats.membersWithoutDuesCount}
            status={sectionStatus.dues}
            errorMessage={loadErrors.dues}
            onRetry={retryAction}
          />
        </div>

        {/* Chart C: Members Distribution by Groups (All Ages + Eligibility Split) */}
        <div className="lg:col-span-6 min-w-0">
          <GroupDistributionChart
            items={groupDistribution}
            isGroupLeader={isGroupLeader}
            status={
              isLoading
                ? 'loading'
                : loadErrors.members || loadErrors.groups
                  ? 'error'
                  : 'ready'
            }
            errorMessage={loadErrors.members || loadErrors.groups}
            onRetry={retryAction}
          />
        </div>

        {/* Chart D: Overdue Arrears by Original Fiscal Year */}
        <div className="lg:col-span-6 min-w-0">
          <OverdueByYearChart
            items={overdueByYear}
            selectedYear={periodMode === 'year' ? effectiveYear : undefined}
            status={sectionStatus.overdueByYear}
            errorMessage={loadErrors.dues}
            onRetry={retryAction}
          />
        </div>

        {/* Chart E: Monthly Collection Performance (for selected/active year) */}
        {effectiveYear !== undefined && (
          <div className={isGroupLeader ? 'lg:col-span-12 min-w-0' : 'lg:col-span-7 min-w-0'}>
            <CollectionPerformanceChart
              data={collectionPerformanceSeries}
              year={effectiveYear}
              status={sectionStatus.dues}
              errorMessage={loadErrors.dues}
              onRetry={retryAction}
            />
          </div>
        )}

        {/* Chart F: Actual Expense Categories (Admin only) */}
        {!isGroupLeader && (
          <div className={effectiveYear !== undefined ? 'lg:col-span-5 min-w-0' : 'lg:col-span-12 min-w-0'}>
            <ExpenseCategoryChart
              items={expenseCategories}
              periodLabel={filter.periodLabel}
              status={sectionStatus.expenses}
              errorMessage={loadErrors.expenses || loadErrors.marriageAidDisbursements}
              onRetry={retryAction}
            />
          </div>
        )}
      </div>

      {/* ==================== RECENT ACTIVITIES (AUDIT LOG) & RECENTLY ADDED MEMBERS ==================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5">
        {/* Real Recent Activities */}
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200/85 shadow-[0_1px_3px_rgba(18,59,112,0.04)] overflow-hidden flex flex-col min-w-0">
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Activity className="w-4 h-4 text-[#2878C8] shrink-0" />
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-bold text-[#172B45] truncate">
                  {isGroupLeader ? 'أحدث نشاطات مجموعتك' : 'أحدث النشاطات (سجل التدقيق)'}
                </h3>
                <p className="text-[11px] text-[#5A687A] truncate">
                  {isGroupLeader
                    ? 'عمليات السداد والانضمام المسموح بالاطلاع عليها في مجموعتك فقط'
                    : 'العمليات الفعلية المسجلة في سجل النشاط (بدون بيانات وهمية)'}
                </p>
              </div>
            </div>
            {!isGroupLeader && currentUser.permissions.includes('audit-logs') && (
              <button
                type="button"
                onClick={() => onNavigate('audit-logs')}
                className="min-h-[40px] px-2.5 rounded-lg text-xs font-semibold text-[#2878C8] hover:text-[#123B70] hover:bg-[#EAF3FC] inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
              >
                <span>السجل الكامل</span>
                <ArrowUpLeft className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="divide-y divide-slate-100 flex-1">
            {activitiesSectionStatus === 'loading' ? (
              <div className="p-4 space-y-3">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : activitiesSectionStatus === 'error' ? (
              <div className="p-6 text-center space-y-2">
                <AlertTriangle className="w-6 h-6 text-[#B83838] mx-auto" />
                <p className="text-xs font-semibold text-[#B83838]">
                  {logsError || 'تعذر تحميل أحدث النشاطات.'}
                </p>
                <button
                  type="button"
                  onClick={() => void fetchInitialAuditLogs()}
                  className="min-h-[36px] px-3 rounded-lg border border-[#DC5555]/30 text-xs font-semibold text-[#B83838] hover:bg-[#DC5555]/10 inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>إعادة المحاولة</span>
                </button>
              </div>
            ) : displayedActivities.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#5A687A]">
                لا توجد نشاطات مسجلة تطابق نطاق العرض الحالي.
              </div>
            ) : (
              displayedActivities.map((act) => (
                <div
                  key={act.id}
                  className="px-4 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-[#F8FAFC]/80 transition-colors"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs sm:text-sm font-bold text-[#172B45]">
                        {act.title}
                      </span>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-[#EAF3FC] text-[#123B70]">
                        {act.sectionLabel}
                      </span>
                      {act.status === 'failure' && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-[#DC5555]/10 text-[#B83838]">
                          محاولة مرفوضة
                        </span>
                      )}
                    </div>
                    {act.description && act.description !== act.title && (
                      <p className="text-xs text-[#4A5568] line-clamp-2 leading-relaxed">
                        {act.description}
                      </p>
                    )}
                    <div className="text-[11px] text-[#5A687A]">
                      بواسطة: <span className="font-semibold text-[#172B45]">{act.actorName}</span>
                    </div>
                  </div>
                  <div className="text-[11px] text-[#5A687A] tabular-nums shrink-0 sm:text-left" dir="ltr">
                    {act.timestampIso
                      ? formatDisplayDate(act.timestampIso, dateFormat, {
                          includeTime: act.source === 'audit_log',
                        })
                      : '—'}
                  </div>
                </div>
              ))
            )}
          </div>

          {!isGroupLeader && logsHasMore && (
            <div className="p-3 border-t border-slate-100 bg-[#F8FAFC]">
              <button
                type="button"
                onClick={() => void handleLoadMoreLogs()}
                disabled={logsLoadingMore}
                className="w-full min-h-[38px] rounded-xl border border-slate-200 bg-white hover:bg-[#EAF3FC] text-xs font-semibold text-[#123B70] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {logsLoadingMore ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>جاري التحميل...</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-3.5 h-3.5" />
                    <span>عرض نشاطات أقدم</span>
                  </>
                )}
              </button>
            </div>
          )}

          {isGroupLeader && recentActivities.length > visibleLeaderActivitiesCount && (
            <div className="p-3 border-t border-slate-100 bg-[#F8FAFC]">
              <button
                type="button"
                onClick={() =>
                  setVisibleLeaderActivitiesCount((prev) => prev + ACTIVITY_PAGE_SIZE)
                }
                className="w-full min-h-[38px] rounded-xl border border-slate-200 bg-white hover:bg-[#EAF3FC] text-xs font-semibold text-[#123B70] inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
                <span>
                  عرض المزيد ({recentActivities.length - visibleLeaderActivitiesCount} متبقي)
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Recently Added Members (with Age Eligibility Status) */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200/85 shadow-[0_1px_3px_rgba(18,59,112,0.04)] overflow-hidden flex flex-col min-w-0">
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <UserPlus className="w-4 h-4 text-[#2878C8] shrink-0" />
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-bold text-[#172B45] truncate">
                  المضافون حديثاً
                </h3>
                <p className="text-[11px] text-[#5A687A] truncate">
                  مرتبون من الأحدث إلى الأقدم مع حالة الأهلية العمرية
                </p>
              </div>
            </div>
            {currentUser.permissions.includes('members') && (
              <button
                type="button"
                onClick={() => onNavigate('members')}
                className="min-h-[40px] px-2.5 rounded-lg text-xs font-semibold text-[#2878C8] hover:text-[#123B70] hover:bg-[#EAF3FC] inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
              >
                <span>الأعضاء</span>
                <ArrowUpLeft className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="divide-y divide-slate-100 flex-1">
            {sectionStatus.members === 'loading' ? (
              <div className="p-4 space-y-3">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : sectionStatus.members === 'error' ? (
              <div className="p-6 text-center text-xs font-semibold text-[#B83838]">
                {loadErrors.members || 'تعذر تحميل قائمة الأعضاء.'}
              </div>
            ) : displayedRecentMembers.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#5A687A]">
                لا يوجد أعضاء مسجلون حالياً.
              </div>
            ) : (
              displayedRecentMembers.map(({ member, addedDateIso, ageDetails }) => (
                <div
                  key={member.id}
                  className="px-4 sm:px-5 py-3 flex items-center justify-between gap-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <button
                      type="button"
                      onClick={() => onSelectMember(member.id)}
                      className="text-xs sm:text-sm font-bold text-[#123B70] hover:underline truncate block text-right cursor-pointer"
                    >
                      {member.name}
                    </button>
                    <div className="text-[11px] text-[#5A687A] truncate">
                      {member.groupName || '—'} ·{' '}
                      <span className="tabular-nums">
                        {addedDateIso ? formatDisplayDate(addedDateIso, dateFormat) : '—'}
                      </span>
                    </div>
                  </div>
                  <div className="shrink-0">
                    <StatusIndicator
                      label={
                        ageDetails.status === 'eligible'
                          ? `مؤهل (${ageDetails.years} سنة)`
                          : ageDetails.status === 'underage'
                            ? `دون 15 (${ageDetails.years} سنة)`
                            : 'ميلاد ناقص'
                      }
                      tone={ageDetails.badgeTone}
                    />
                  </div>
                </div>
              ))
            )}
          </div>

          {recentlyAddedMembers.length > visibleMembersCount && (
            <div className="p-3 border-t border-slate-100 bg-[#F8FAFC]">
              <button
                type="button"
                onClick={() => setVisibleMembersCount((prev) => prev + LIST_PAGE_STEP)}
                className="w-full min-h-[38px] rounded-xl border border-slate-200 bg-white hover:bg-[#EAF3FC] text-xs font-semibold text-[#123B70] inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
                <span>
                  عرض المزيد ({recentlyAddedMembers.length - visibleMembersCount} عضو)
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ==================== BOTTOM OPERATIONAL LISTS ==================== */}
      <div
        className={`grid grid-cols-1 ${
          isGroupLeader ? 'md:grid-cols-2' : 'md:grid-cols-2 xl:grid-cols-3'
        } gap-4 sm:gap-5`}
      >
        {/* Latest Effective Payments (Scoped) */}
        <div className="bg-white rounded-2xl border border-slate-200/85 shadow-[0_1px_3px_rgba(18,59,112,0.04)] overflow-hidden flex flex-col min-w-0">
          <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-[#172B45] truncate">آخر عمليات السداد</h3>
              <p className="text-[11px] text-[#5A687A] truncate">{filter.periodLabel}</p>
            </div>
            {currentUser.permissions.includes('payments') && (
              <button
                type="button"
                onClick={() => onNavigate('payments')}
                className="min-h-[40px] px-2.5 rounded-lg text-xs font-semibold text-[#2878C8] hover:text-[#123B70] hover:bg-[#EAF3FC] inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
              >
                <span>السجل</span>
                <ArrowUpLeft className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <div className="divide-y divide-slate-100 flex-1">
            {sectionStatus.payments === 'loading' ? (
              <div className="p-4 space-y-2.5">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : sectionStatus.payments === 'error' ? (
              <div className="p-6 text-center text-xs font-semibold text-[#B83838]">
                {loadErrors.payments || 'تعذر تحميل عمليات السداد.'}
              </div>
            ) : displayedPayments.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#5A687A]">
                لا توجد عمليات سداد فعلية في {filter.periodLabel}.
              </div>
            ) : (
              displayedPayments.map((pay) => (
                <div key={pay.id} className="px-4 py-3 flex items-center justify-between gap-2.5">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onSelectMember(pay.memberId)}
                      className="text-xs sm:text-sm font-bold text-[#123B70] hover:underline truncate block text-right cursor-pointer"
                    >
                      {pay.memberName}
                    </button>
                    <div className="text-[11px] text-[#5A687A] truncate tabular-nums">
                      سنة {pay.year} · {formatDisplayDate(pay.date, dateFormat)}
                    </div>
                  </div>
                  <div className="text-left shrink-0">
                    <div className="text-xs sm:text-sm font-bold text-[#127C51] tabular-nums">
                      +{formatCurrency(pay.amount)}
                    </div>
                    <div className="text-[11px] text-[#5A687A]">{pay.status}</div>
                  </div>
                </div>
              ))
            )}
          </div>
          {recentPayments.length > visiblePaymentsCount && (
            <div className="p-2.5 border-t border-slate-100 bg-[#F8FAFC]">
              <button
                type="button"
                onClick={() => setVisiblePaymentsCount((prev) => prev + LIST_PAGE_STEP)}
                className="w-full min-h-[36px] rounded-lg border border-slate-200 bg-white hover:bg-[#EAF3FC] text-xs font-semibold text-[#123B70] cursor-pointer"
              >
                عرض المزيد ({recentPayments.length - visiblePaymentsCount})
              </button>
            </div>
          )}
        </div>

        {/* Latest Actual Outflows: Expenses + Marriage Aid Disbursements (Admin only) */}
        {!isGroupLeader && (
          <div className="bg-white rounded-2xl border border-slate-200/85 shadow-[0_1px_3px_rgba(18,59,112,0.04)] overflow-hidden flex flex-col min-w-0">
            <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-[#172B45] truncate">
                  آخر المصروفات والمعونات المصروفة
                </h3>
                <p className="text-[11px] text-[#5A687A] truncate">{filter.periodLabel}</p>
              </div>
              {currentUser.permissions.includes('expenses') && (
                <button
                  type="button"
                  onClick={() => onNavigate('expenses')}
                  className="min-h-[40px] px-2.5 rounded-lg text-xs font-semibold text-[#2878C8] hover:text-[#123B70] hover:bg-[#EAF3FC] inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
                >
                  <span>المصروفات</span>
                  <ArrowUpLeft className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div className="divide-y divide-slate-100 flex-1">
              {sectionStatus.expenses === 'loading' ? (
                <div className="p-4 space-y-2.5">
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : sectionStatus.expenses === 'error' ? (
                <div className="p-6 text-center text-xs font-semibold text-[#B83838]">
                  {loadErrors.expenses || 'تعذر تحميل عمليات الصرف.'}
                </div>
              ) : displayedOutflows.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#5A687A]">
                  لا توجد مصروفات أو معونات مصروفة في {filter.periodLabel}.
                </div>
              ) : (
                displayedOutflows.map((out) => (
                  <div key={out.id} className="px-4 py-3 flex items-center justify-between gap-2.5">
                    <div className="min-w-0">
                      <div className="text-xs sm:text-sm font-bold text-[#172B45] truncate">
                        {out.title}
                      </div>
                      <div className="text-[11px] text-[#5A687A] truncate tabular-nums">
                        {out.subtitle} · {formatDisplayDate(out.date, dateFormat)}
                      </div>
                    </div>
                    <div className="text-xs sm:text-sm font-bold text-[#B83838] tabular-nums shrink-0">
                      -{formatCurrency(out.amount)}
                    </div>
                  </div>
                ))
              )}
            </div>
            {recentOutflows.length > visibleOutflowsCount && (
              <div className="p-2.5 border-t border-slate-100 bg-[#F8FAFC]">
                <button
                  type="button"
                  onClick={() => setVisibleOutflowsCount((prev) => prev + LIST_PAGE_STEP)}
                  className="w-full min-h-[36px] rounded-lg border border-slate-200 bg-white hover:bg-[#EAF3FC] text-xs font-semibold text-[#123B70] cursor-pointer"
                >
                  عرض المزيد ({recentOutflows.length - visibleOutflowsCount})
                </button>
              </div>
            )}
          </div>
        )}

        {/* Overdue Alerts (Scoped, non-upcoming only) */}
        <div className="bg-white rounded-2xl border border-slate-200/85 shadow-[0_1px_3px_rgba(18,59,112,0.04)] overflow-hidden flex flex-col min-w-0">
          <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-[#172B45] truncate">تنبيهات المتأخرات</h3>
              <p className="text-[11px] text-[#5A687A] truncate">
                {filter.periodLabel} · أعلى الأرصدة المتبقية
              </p>
            </div>
            {currentUser.permissions.includes('overdue') && (
              <button
                type="button"
                onClick={() => onNavigate('overdue')}
                className="min-h-[40px] px-2.5 rounded-lg text-xs font-semibold text-[#B83838] hover:bg-[#DC5555]/10 inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
              >
                <span>المتابعة</span>
                <ArrowUpLeft className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <div className="divide-y divide-slate-100 flex-1">
            {sectionStatus.dues === 'loading' ? (
              <div className="p-4 space-y-2.5">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : sectionStatus.dues === 'error' ? (
              <div className="p-6 text-center text-xs font-semibold text-[#B83838]">
                {loadErrors.dues || 'تعذر تحميل بيانات المتأخرات.'}
              </div>
            ) : displayedOverdue.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#127C51] font-semibold">
                {duesStats.isFutureYear
                  ? `لا توجد متأخرات مستحقة (${filter.periodLabel} مستقبلية مجدولة).`
                  : duesStats.source === 'none'
                    ? `لا توجد مستحقات منشأة في ${filter.periodLabel}.`
                    : `جميع الأعضاء مسددون في ${filter.periodLabel}.`}
              </div>
            ) : (
              displayedOverdue.map((alert) => (
                <div
                  key={alert.member.id}
                  className="px-4 py-3 flex items-center justify-between gap-2.5"
                >
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onSelectMember(alert.member.id)}
                      className="text-xs sm:text-sm font-bold text-[#123B70] hover:underline truncate block text-right cursor-pointer"
                    >
                      {alert.member.name}
                    </button>
                    <div className="text-[11px] text-[#5A687A] truncate">
                      {alert.member.groupName} · {alert.unpaidDuesCount} بند
                      {periodMode !== 'year' && alert.yearsLabel ? ` (${alert.yearsLabel})` : ''}
                    </div>
                  </div>
                  <div className="text-left shrink-0">
                    <div className="text-xs font-bold text-[#B83838] tabular-nums">
                      {formatCurrency(alert.remaining)}
                    </div>
                    <div className="text-[11px] text-[#5A687A]">متبقي</div>
                  </div>
                </div>
              ))
            )}
          </div>
          {overdueAlerts.length > visibleOverdueCount && (
            <div className="p-2.5 border-t border-slate-100 bg-[#F8FAFC]">
              <button
                type="button"
                onClick={() => setVisibleOverdueCount((prev) => prev + LIST_PAGE_STEP)}
                className="w-full min-h-[36px] rounded-lg border border-slate-200 bg-white hover:bg-[#DC5555]/10 text-xs font-semibold text-[#B83838] cursor-pointer"
              >
                عرض المزيد ({overdueAlerts.length - visibleOverdueCount})
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
