import React, { useState, useMemo } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import { formatCurrency, addCurrency } from '../../utils/formatters';
import {
  DashboardSectionStatus,
  GroupDistributionItem,
  OverdueByYearItem,
  RevenueExpensePoint,
} from '../../utils/dashboardAnalytics';

function ChartStateShell({
  status,
  errorMessage,
  emptyMessage,
  emptyTone = 'neutral',
  onRetry,
  heightClass = 'h-48',
}: {
  status: DashboardSectionStatus;
  errorMessage?: string;
  emptyMessage: string;
  emptyTone?: 'neutral' | 'success';
  onRetry?: () => void;
  heightClass?: string;
}) {
  if (status === 'loading') {
    return (
      <div className={`${heightClass} flex flex-col justify-center gap-3 animate-pulse py-4`}>
        <div className="h-3 w-3/4 rounded-lg bg-slate-200/70" />
        <div className="h-24 w-full rounded-xl bg-slate-100" />
        <div className="h-3 w-1/2 rounded-lg bg-slate-200/70" />
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div
        className={`${heightClass} flex flex-col items-center justify-center text-center gap-2.5 p-4 rounded-xl bg-[#DC5555]/5 border border-[#DC5555]/20`}
      >
        <AlertTriangle className="w-6 h-6 text-[#B83838]" aria-hidden="true" />
        <p className="text-xs font-semibold text-[#B83838] max-w-xs leading-relaxed">
          {errorMessage || 'تعذر تحميل بيانات هذا الرسم البياني. لا يتم عرض أصفار بدلاً من البيانات.'}
        </p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="min-h-[36px] px-3 rounded-lg bg-white border border-[#DC5555]/30 text-[#B83838] hover:bg-[#DC5555]/10 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>إعادة المحاولة</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className={`${heightClass} flex flex-col items-center justify-center text-center gap-2 p-4 rounded-xl ${
        emptyTone === 'success'
          ? 'bg-[#16A36A]/5 border border-[#16A36A]/15 text-[#127C51]'
          : 'bg-[#F8FAFC] border border-slate-200/70 text-[#5A687A]'
      }`}
    >
      {emptyTone === 'success' && <CheckCircle2 className="w-6 h-6 text-[#16A36A]" aria-hidden="true" />}
      <p className="text-xs font-medium max-w-xs leading-relaxed">{emptyMessage}</p>
    </div>
  );
}

export function RevenueExpenseChart({
  data,
  periodLabel,
  granularity = 'monthly',
  hideExpenses = false,
  status = 'ready',
  errorMessage,
  onRetry,
}: {
  data: RevenueExpensePoint[];
  periodLabel: string;
  granularity?: 'monthly' | 'yearly';
  hideExpenses?: boolean;
  status?: DashboardSectionStatus;
  errorMessage?: string;
  onRetry?: () => void;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const totals = useMemo(() => {
    const rev = addCurrency(...data.map((d) => d.revenue));
    const exp = hideExpenses ? 0 : addCurrency(...data.map((d) => d.expenses));
    return {
      revenue: rev,
      expenses: exp,
      net: addCurrency(rev, -exp),
    };
  }, [data, hideExpenses]);

  const hasNonZeroData = data.some((d) => d.revenue > 0 || (!hideExpenses && d.expenses > 0));
  const rawMax = Math.max(
    ...data.map((d) => Math.max(d.revenue, hideExpenses ? 0 : d.expenses)),
    0
  );
  const stepUnit =
    rawMax <= 300
      ? 100
      : rawMax <= 900
        ? 300
        : rawMax <= 3000
          ? 1000
          : Math.ceil(rawMax / 3 / 500) * 500;
  const maxVal = Math.max(stepUnit * 3, 300);
  const ySteps = [0, stepUnit, stepUnit * 2, stepUnit * 3];

  const activeItem = hoveredIdx !== null ? data[hoveredIdx] : null;
  const effectiveStatus: DashboardSectionStatus =
    status === 'loading' || status === 'error'
      ? status
      : data.length === 0 || !hasNonZeroData
        ? 'empty'
        : 'ready';

  return (
    <div className="bg-white rounded-2xl border border-slate-200/85 p-4 sm:p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)] h-full flex flex-col justify-between min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
        <div className="min-w-0">
          <h3 className="text-base font-bold text-[#172B45] font-display">
            {hideExpenses ? 'مخطط التحصيل الفعلي للمجموعة' : 'الإيرادات المحصلة والمصروفات الفعلية'}
          </h3>
          <p className="text-xs text-[#4A5568] mt-0.5 tabular-nums">
            {granularity === 'yearly' ? 'مقارنة سنوية' : 'توزيع شهري'} — {periodLabel} (دون احتساب المستحقات غير المحصلة أو القطات)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-[#172B45]">
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#2878C8]" />
            <span>الإيرادات المحصلة</span>
          </div>
          {!hideExpenses && (
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#E99A35]" />
              <span>المصروفات الفعلية</span>
            </div>
          )}
        </div>
      </div>

      {effectiveStatus !== 'ready' ? (
        <ChartStateShell
          status={effectiveStatus}
          errorMessage={errorMessage}
          emptyMessage={
            hideExpenses
              ? `لا توجد مدفوعات محصلة مسجلة لمجموعتك خلال ${periodLabel}.`
              : `لا توجد إيرادات محصلة أو مصروفات فعلية مسجلة خلال ${periodLabel}.`
          }
          onRetry={onRetry}
          heightClass="h-56"
        />
      ) : (
        <>
          {/* Compact Period Totals Strip including Net Flow */}
          <div
            className={`grid ${
              hideExpenses ? 'grid-cols-1' : 'grid-cols-1 min-[420px]:grid-cols-3'
            } gap-2 mb-3 text-xs`}
          >
            <div className="px-3 py-2 rounded-xl bg-[#EAF3FC]/70 border border-[#2878C8]/15 flex items-center justify-between gap-2">
              <span className="text-[#4A5568] font-medium">الإيرادات المحصلة</span>
              <span className="font-bold text-[#123B70] tabular-nums">
                {formatCurrency(totals.revenue)}
              </span>
            </div>
            {!hideExpenses && (
              <>
                <div className="px-3 py-2 rounded-xl bg-[#E99A35]/10 border border-[#E99A35]/20 flex items-center justify-between gap-2">
                  <span className="text-[#4A5568] font-medium">المصروفات الفعلية</span>
                  <span className="font-bold text-[#9E5F11] tabular-nums">
                    {formatCurrency(totals.expenses)}
                  </span>
                </div>
                <div
                  className={`px-3 py-2 rounded-xl border flex items-center justify-between gap-2 ${
                    totals.net >= 0
                      ? 'bg-[#16A36A]/8 border-[#16A36A]/20'
                      : 'bg-[#DC5555]/8 border-[#DC5555]/20'
                  }`}
                >
                  <span className="text-[#4A5568] font-medium">صافي حركة الفترة</span>
                  <span
                    className={`font-bold tabular-nums ${
                      totals.net >= 0 ? 'text-[#127C51]' : 'text-[#B83838]'
                    }`}
                  >
                    {totals.net > 0 ? '+' : ''}
                    {formatCurrency(totals.net)}
                  </span>
                </div>
              </>
            )}
          </div>

          {/* Selected bar summary on touch / hover */}
          {activeItem && (
            <div className="mb-2.5 px-3 py-2 rounded-xl bg-[#123B70]/5 border border-[#123B70]/15 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-[#123B70]">{activeItem.label}</span>
              <div className="flex flex-wrap items-center gap-3 tabular-nums">
                <span className="font-semibold text-[#2878C8]">
                  إيراد: {formatCurrency(activeItem.revenue)}
                </span>
                {!hideExpenses && (
                  <>
                    <span className="font-semibold text-[#9E5F11]">
                      صرف: {formatCurrency(activeItem.expenses)}
                      {activeItem.marriageAid > 0
                        ? ` (منها معونة: ${formatCurrency(activeItem.marriageAid)})`
                        : ''}
                    </span>
                    <span
                      className={`font-bold ${
                        activeItem.net >= 0 ? 'text-[#127C51]' : 'text-[#B83838]'
                      }`}
                    >
                      الصافي: {activeItem.net > 0 ? '+' : ''}
                      {formatCurrency(activeItem.net)}
                    </span>
                  </>
                )}
              </div>
            </div>
          )}

          <p className="sm:hidden text-[11px] text-[#5A687A] mb-1.5">
            اضغط على أي عمود لعرض القيمة الفعلية أو مرّر أفقياً داخل المخطط
          </p>
          <div className="relative overflow-x-auto pb-1 -mx-1 px-1">
            <div className={data.length > 6 ? 'min-w-[460px] sm:min-w-[520px]' : 'min-w-full'}>
              <div className="relative h-52 sm:h-56 flex items-end gap-1.5 sm:gap-2 pt-5 pr-12 sm:pr-14 pl-2">
                {/* Y-axis unit label */}
                <span className="absolute top-0 right-0 text-[10px] font-semibold text-[#5A687A]">
                  (ر.س)
                </span>
                {/* Y-axis grid lines */}
                <div className="absolute inset-0 right-12 sm:right-14 left-2 top-5 bottom-7 pointer-events-none flex flex-col justify-between">
                  {[...ySteps].reverse().map((step) => (
                    <div
                      key={step}
                      className="relative flex items-center w-full border-t border-dashed border-slate-200"
                    >
                      <span className="absolute -right-12 sm:-right-14 text-[11px] text-[#4A5568] tabular-nums w-11 sm:w-12 text-left">
                        {step.toLocaleString('en-US')}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Bars */}
                {data.map((item, idx) => {
                  const revH = Math.round((item.revenue / maxVal) * 100);
                  const expH = Math.round((item.expenses / maxVal) * 100);
                  const isHovered = hoveredIdx === idx;

                  return (
                    <button
                      key={item.key}
                      type="button"
                      onMouseEnter={() => setHoveredIdx(idx)}
                      onMouseLeave={() => setHoveredIdx(null)}
                      onClick={() => setHoveredIdx((prev) => (prev === idx ? null : idx))}
                      className="relative flex-1 h-full flex flex-col justify-end items-center group cursor-pointer focus:outline-none"
                      aria-label={
                        hideExpenses
                          ? `${item.label}: الإيرادات ${formatCurrency(item.revenue)}`
                          : `${item.label}: الإيرادات ${formatCurrency(item.revenue)}، المصروفات ${formatCurrency(item.expenses)}، الصافي ${formatCurrency(item.net)}`
                      }
                    >
                      {isHovered && (
                        <div className="hidden sm:block absolute -top-2 z-20 bg-[#123B70] text-white rounded-lg px-2.5 py-1.5 text-[11px] shadow-lg whitespace-nowrap pointer-events-none text-right">
                          <div className="font-bold mb-0.5">{item.label}</div>
                          <div className="tabular-nums text-[#93C5FD]">
                            إيراد محصل: {formatCurrency(item.revenue)}
                          </div>
                          {!hideExpenses && (
                            <>
                              <div className="tabular-nums text-[#FCD34D]">
                                مصروفات فعلية: {formatCurrency(item.expenses)}
                              </div>
                              <div className="tabular-nums text-[#86EFAC] border-t border-white/15 mt-0.5 pt-0.5">
                                الصافي: {item.net > 0 ? '+' : ''}
                                {formatCurrency(item.net)}
                              </div>
                            </>
                          )}
                        </div>
                      )}

                      <div
                        className={`w-full h-[calc(100%-28px)] flex items-end justify-center gap-1 px-0.5 rounded-t-md transition-colors ${
                          isHovered ? 'bg-[#EAF3FC]/70' : ''
                        }`}
                      >
                        <div
                          className={`${
                            data.length <= 5 ? 'w-6 sm:w-8' : 'w-3 sm:w-3.5'
                          } rounded-t-md bg-[#2878C8] group-hover:bg-[#123B70] transition-all duration-150`}
                          style={{ height: `${item.revenue > 0 ? Math.max(revH, 4) : 0}%` }}
                        />
                        {!hideExpenses && (
                          <div
                            className={`${
                              data.length <= 5 ? 'w-6 sm:w-8' : 'w-2.5 sm:w-3'
                            } rounded-t-md bg-[#E99A35] group-hover:bg-[#d18626] transition-all duration-150`}
                            style={{ height: `${item.expenses > 0 ? Math.max(expH, 4) : 0}%` }}
                          />
                        )}
                      </div>

                      <span
                        className={`mt-2 h-5 text-[11px] font-medium whitespace-nowrap tabular-nums ${
                          isHovered ? 'text-[#123B70] font-bold' : 'text-[#4A5568]'
                        }`}
                      >
                        {item.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export function SubscriptionDonutChart({
  paidCount,
  partialCount,
  overdueCount,
  upcomingCount = 0,
  periodLabel,
  membersWithoutDuesCount = 0,
  status = 'ready',
  errorMessage,
  onRetry,
}: {
  paidCount: number;
  partialCount: number;
  overdueCount: number;
  upcomingCount?: number;
  periodLabel: string;
  membersWithoutDuesCount?: number;
  status?: DashboardSectionStatus;
  errorMessage?: string;
  onRetry?: () => void;
}) {
  const sum = paidCount + partialCount + overdueCount + upcomingCount;
  const paidPct = sum === 0 ? 0 : Math.round((paidCount / sum) * 100);
  const partialPct = sum === 0 ? 0 : Math.round((partialCount / sum) * 100);
  const overduePct = sum === 0 ? 0 : Math.round((overdueCount / sum) * 100);
  const upcomingPct =
    sum === 0 ? 0 : Math.max(0, 100 - paidPct - partialPct - overduePct);

  const radius = 56;
  const circumference = 2 * Math.PI * radius;

  const paidDash = sum === 0 ? 0 : (paidCount / sum) * circumference;
  const partialDash = sum === 0 ? 0 : (partialCount / sum) * circumference;
  const overdueDash = sum === 0 ? 0 : (overdueCount / sum) * circumference;
  const upcomingDash = sum === 0 ? 0 : (upcomingCount / sum) * circumference;

  const effectiveStatus: DashboardSectionStatus =
    status === 'loading' || status === 'error'
      ? status
      : sum === 0
        ? 'empty'
        : 'ready';

  return (
    <div className="bg-white rounded-2xl border border-slate-200/85 p-4 sm:p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)] h-full flex flex-col justify-between min-w-0">
      <div className="mb-3">
        <h3 className="text-base font-bold text-[#172B45] font-display">حالة سداد الاشتراكات</h3>
        <p className="text-xs text-[#4A5568] mt-0.5 tabular-nums">
          تصنيف الأعضاء ذوي المستحقات الفعلية — {periodLabel}
        </p>
      </div>

      {effectiveStatus !== 'ready' ? (
        <ChartStateShell
          status={effectiveStatus}
          errorMessage={errorMessage}
          emptyMessage={`لم تُنشأ مستحقات للأعضاء في ${periodLabel} بعد.`}
          onRetry={onRetry}
          heightClass="h-56"
        />
      ) : (
        <>
          <div className="my-3 flex items-center justify-center">
            <div className="relative w-40 h-40 sm:w-44 sm:h-44 flex items-center justify-center">
              <svg className="w-full h-full -rotate-90" viewBox="0 0 150 150" aria-hidden="true">
                <circle
                  cx="75"
                  cy="75"
                  r={radius}
                  fill="none"
                  stroke="#F1F5F9"
                  strokeWidth="18"
                />
                {paidDash > 0 && (
                  <circle
                    cx="75"
                    cy="75"
                    r={radius}
                    fill="none"
                    stroke="#16A36A"
                    strokeWidth="18"
                    strokeDasharray={`${paidDash} ${circumference}`}
                    strokeDashoffset={0}
                    strokeLinecap="butt"
                  />
                )}
                {partialDash > 0 && (
                  <circle
                    cx="75"
                    cy="75"
                    r={radius}
                    fill="none"
                    stroke="#E99A35"
                    strokeWidth="18"
                    strokeDasharray={`${partialDash} ${circumference}`}
                    strokeDashoffset={-paidDash}
                    strokeLinecap="butt"
                  />
                )}
                {overdueDash > 0 && (
                  <circle
                    cx="75"
                    cy="75"
                    r={radius}
                    fill="none"
                    stroke="#DC5555"
                    strokeWidth="18"
                    strokeDasharray={`${overdueDash} ${circumference}`}
                    strokeDashoffset={-(paidDash + partialDash)}
                    strokeLinecap="butt"
                  />
                )}
                {upcomingDash > 0 && (
                  <circle
                    cx="75"
                    cy="75"
                    r={radius}
                    fill="none"
                    stroke="#64748B"
                    strokeWidth="18"
                    strokeDasharray={`${upcomingDash} ${circumference}`}
                    strokeDashoffset={-(paidDash + partialDash + overdueDash)}
                    strokeLinecap="butt"
                  />
                )}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                <span className="text-2xl font-bold text-[#172B45] tabular-nums">{paidPct}%</span>
                <span className="text-[11px] font-medium text-[#4A5568]">مسدد بالكامل</span>
                <span className="text-[10px] text-[#5A687A] tabular-nums mt-0.5">
                  من {sum} عضو
                </span>
              </div>
            </div>
          </div>

          <div className="space-y-2 pt-3 border-t border-slate-100 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[#172B45] font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#16A36A] shrink-0" />
                <span>مسدد بالكامل</span>
              </div>
              <span className="font-bold text-[#127C51] tabular-nums">
                {paidCount} عضو ({paidPct}%)
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[#172B45] font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#E99A35] shrink-0" />
                <span>مدفوع جزئياً</span>
              </div>
              <span className="font-bold text-[#9E5F11] tabular-nums">
                {partialCount} عضو ({partialPct}%)
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[#172B45] font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#DC5555] shrink-0" />
                <span>غير مسدد (مستحق)</span>
              </div>
              <span className="font-bold text-[#B83838] tabular-nums">
                {overdueCount} عضو ({overduePct}%)
              </span>
            </div>
            {upcomingCount > 0 && (
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[#172B45] font-medium">
                  <span className="w-2.5 h-2.5 rounded-sm bg-[#64748B] shrink-0" />
                  <span>مجدول مستقبلي (غير متأخر)</span>
                </div>
                <span className="font-bold text-[#475569] tabular-nums">
                  {upcomingCount} عضو ({upcomingPct}%)
                </span>
              </div>
            )}
            <p className="text-[10px] text-[#5A687A] pt-1.5 border-t border-slate-100 leading-relaxed">
              تصنيف حصري بلا تكرار على أساس المستحقات المنشأة فعلياً، ولا يُعد المستحق المستقبلي متأخراً.
              {membersWithoutDuesCount > 0
                ? ` يوجد ${membersWithoutDuesCount} عضو مؤهل نشط لم تُنشأ لهم مستحقات بعد.`
                : ''}
            </p>
          </div>
        </>
      )}
    </div>
  );
}

export function GroupDistributionChart({
  items,
  isGroupLeader = false,
  status = 'ready',
  errorMessage,
  onRetry,
}: {
  items: GroupDistributionItem[];
  isGroupLeader?: boolean;
  status?: DashboardSectionStatus;
  errorMessage?: string;
  onRetry?: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const maxMembers = useMemo(
    () => Math.max(...items.map((i) => i.totalMembers), 1),
    [items]
  );
  const visibleItems = showAll ? items : items.slice(0, 6);
  const totalAll = useMemo(
    () => items.reduce((s, i) => s + i.totalMembers, 0),
    [items]
  );

  const effectiveStatus: DashboardSectionStatus =
    status === 'loading' || status === 'error'
      ? status
      : items.length === 0 || totalAll === 0
        ? 'empty'
        : 'ready';

  return (
    <div className="bg-white rounded-2xl border border-slate-200/85 p-4 sm:p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)] h-full flex flex-col justify-between min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-2.5 mb-3">
        <div className="min-w-0">
          <h3 className="text-base font-bold text-[#172B45] font-display">
            {isGroupLeader ? 'توزيع الأهلية العمرية في مجموعتك' : 'توزيع الأعضاء حسب المجموعات'}
          </h3>
          <p className="text-xs text-[#4A5568] mt-0.5">
            يشمل جميع الأعمار مع التفريق بين المؤهلين مالياً (15+) وغير المؤهلين
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-medium text-[#172B45]">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#123B70]" />
            مؤهل (15+)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#E99A35]" />
            دون 15
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#DC5555]" />
            ميلاد ناقص
          </span>
        </div>
      </div>

      {effectiveStatus !== 'ready' ? (
        <ChartStateShell
          status={effectiveStatus}
          errorMessage={errorMessage}
          emptyMessage="لا توجد مجموعات أو أعضاء مسجلون لعرض التوزيع."
          onRetry={onRetry}
          heightClass="h-48"
        />
      ) : (
        <div className="space-y-3.5 flex-1">
          {visibleItems.map((grp) => {
            const barWidthPct = Math.max(
              Math.round((grp.totalMembers / maxMembers) * 100),
              grp.totalMembers > 0 ? 6 : 0
            );
            const eligibleSeg =
              grp.totalMembers > 0 ? (grp.eligibleCount / grp.totalMembers) * 100 : 0;
            const underageSeg =
              grp.totalMembers > 0 ? (grp.underageCount / grp.totalMembers) * 100 : 0;
            const incompleteSeg =
              grp.totalMembers > 0 ? (grp.incompleteBirthDateCount / grp.totalMembers) * 100 : 0;

            return (
              <div key={grp.groupId} className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
                  <span className="font-bold text-[#172B45] truncate">{grp.groupName}</span>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] tabular-nums text-[#5A687A]">
                    <span className="font-bold text-[#123B70]">{grp.totalMembers} عضو</span>
                    <span>· مؤهل: {grp.eligibleCount}</span>
                    {grp.underageCount > 0 && (
                      <span className="text-[#9E5F11]">· دون 15: {grp.underageCount}</span>
                    )}
                    {grp.incompleteBirthDateCount > 0 && (
                      <span className="text-[#B83838]">
                        · ناقص: {grp.incompleteBirthDateCount}
                      </span>
                    )}
                  </div>
                </div>
                <div className="h-3 w-full rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full flex rounded-full overflow-hidden transition-all duration-300"
                    style={{ width: `${barWidthPct}%` }}
                  >
                    {grp.eligibleCount > 0 && (
                      <div
                        className="h-full bg-[#123B70]"
                        style={{ width: `${eligibleSeg}%` }}
                        title={`مؤهلون مالياً: ${grp.eligibleCount}`}
                      />
                    )}
                    {grp.underageCount > 0 && (
                      <div
                        className="h-full bg-[#E99A35]"
                        style={{ width: `${underageSeg}%` }}
                        title={`دون 15 سنة: ${grp.underageCount}`}
                      />
                    )}
                    {grp.incompleteBirthDateCount > 0 && (
                      <div
                        className="h-full bg-[#DC5555]"
                        style={{ width: `${incompleteSeg}%` }}
                        title={`تاريخ ميلاد غير مكتمل: ${grp.incompleteBirthDateCount}`}
                      />
                    )}
                  </div>
                </div>
              </div>
            );
          })}

          {items.length > 6 && (
            <button
              type="button"
              onClick={() => setShowAll((prev) => !prev)}
              className="w-full min-h-[38px] mt-2 rounded-xl border border-slate-200 bg-[#F8FAFC] hover:bg-[#EAF3FC] text-xs font-semibold text-[#123B70] cursor-pointer transition-colors"
            >
              {showAll ? 'عرض أول 6 مجموعات فقط' : `عرض جميع المجموعات (${items.length})`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function OverdueByYearChart({
  items,
  selectedYear,
  status = 'ready',
  errorMessage,
  onRetry,
}: {
  items: OverdueByYearItem[];
  selectedYear?: number;
  status?: DashboardSectionStatus;
  errorMessage?: string;
  onRetry?: () => void;
}) {
  const maxRem = useMemo(
    () => Math.max(...items.map((i) => i.totalRemaining), 1),
    [items]
  );
  const grandTotal = useMemo(
    () => addCurrency(...items.map((i) => i.totalRemaining)),
    [items]
  );

  const effectiveStatus: DashboardSectionStatus =
    status === 'loading' || status === 'error'
      ? status
      : items.length === 0 || grandTotal === 0
        ? 'empty'
        : 'ready';

  return (
    <div className="bg-white rounded-2xl border border-slate-200/85 p-4 sm:p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)] h-full flex flex-col justify-between min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-2.5 mb-3">
        <div className="min-w-0">
          <h3 className="text-base font-bold text-[#172B45] font-display">
            المتأخرات حسب السنوات الأصلية
          </h3>
          <p className="text-xs text-[#4A5568] mt-0.5">
            كل مستحق مرتبط بسنة إنشائه الأصلية دون ترحيل أو تكرار الديون
          </p>
        </div>
        {effectiveStatus === 'ready' && (
          <div className="text-left shrink-0">
            <div className="text-[11px] text-[#5A687A]">الإجمالي غير المسدد</div>
            <div className="text-sm font-bold text-[#B83838] tabular-nums">
              {formatCurrency(grandTotal)}
            </div>
          </div>
        )}
      </div>

      {effectiveStatus !== 'ready' ? (
        <ChartStateShell
          status={effectiveStatus}
          errorMessage={errorMessage}
          emptyMessage="لا توجد متأخرات مستحقة على أي سنة مالية حالياً."
          emptyTone="success"
          onRetry={onRetry}
          heightClass="h-48"
        />
      ) : (
        <div className="space-y-3.5 flex-1">
          <div className="flex flex-wrap items-center gap-3 text-[11px] font-medium text-[#172B45]">
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#B83838]" />
              اشتراكات شهرية متبقية
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#E99A35]" />
              رسوم تأسيس متبقية
            </span>
          </div>

          {items.map((row) => {
            const barPct = Math.max(Math.round((row.totalRemaining / maxRem) * 100), 6);
            const foundingSeg =
              row.totalRemaining > 0 ? (row.foundingRemaining / row.totalRemaining) * 100 : 0;
            const monthlySeg = Math.max(0, 100 - foundingSeg);
            const isSelected = selectedYear !== undefined && row.year === selectedYear;

            return (
              <div
                key={row.year}
                className={`p-2.5 rounded-xl border ${
                  isSelected
                    ? 'bg-[#EAF3FC]/55 border-[#2878C8]/35'
                    : 'bg-[#F8FAFC] border-slate-200/70'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs mb-1.5">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-[#123B70] tabular-nums">
                      سنة {row.year}
                    </span>
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[#4A5568]">
                      {row.yearStatus}
                    </span>
                    {isSelected && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#2878C8] text-white">
                        المعروضة
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 tabular-nums">
                    <span className="text-[11px] text-[#5A687A]">
                      {row.membersCount} عضو · {row.duesCount} بند
                    </span>
                    <strong className="text-[#B83838]">
                      {formatCurrency(row.totalRemaining)}
                    </strong>
                  </div>
                </div>
                <div className="h-2.5 w-full rounded-full bg-slate-200/70 overflow-hidden">
                  <div
                    className="h-full flex rounded-full overflow-hidden transition-all duration-300"
                    style={{ width: `${barPct}%` }}
                  >
                    {row.monthlyRemaining > 0 && (
                      <div
                        className="h-full bg-[#B83838]"
                        style={{ width: `${monthlySeg}%` }}
                        title={`اشتراكات شهرية: ${formatCurrency(row.monthlyRemaining)}`}
                      />
                    )}
                    {row.foundingRemaining > 0 && (
                      <div
                        className="h-full bg-[#E99A35]"
                        style={{ width: `${foundingSeg}%` }}
                        title={`رسوم تأسيس: ${formatCurrency(row.foundingRemaining)}`}
                      />
                    )}
                  </div>
                </div>
              </div>
            );
          })}

          <p className="text-[10px] text-[#5A687A] pt-1">
            تُستبعد السنوات المستقبلية المجدولة (قادمة) والبنود ذات حالة قادم تلقائياً.
          </p>
        </div>
      )}
    </div>
  );
}

export function ExpenseCategoryChart({
  items,
  periodLabel,
  status = 'ready',
  errorMessage,
  onRetry,
}: {
  items: { category: string; amount: number }[];
  periodLabel?: string;
  status?: DashboardSectionStatus;
  errorMessage?: string;
  onRetry?: () => void;
}) {
  const sum = useMemo(() => items.reduce((acc, item) => acc + item.amount, 0), [items]);
  const colors = ['#123B70', '#2878C8', '#4A90D9', '#E99A35', '#16A36A'];

  const effectiveStatus: DashboardSectionStatus =
    status === 'loading' || status === 'error'
      ? status
      : items.length === 0 || sum === 0
        ? 'empty'
        : 'ready';

  return (
    <div className="bg-white rounded-2xl border border-slate-200/85 p-4 sm:p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)] h-full min-w-0">
      <div className="mb-4">
        <h3 className="text-base font-bold text-[#172B45] font-display">
          توزيع المصروفات الفعلية حسب التصنيف
        </h3>
        <p className="text-xs text-[#4A5568] mt-0.5">
          {periodLabel
            ? `نسبة كل بند خلال ${periodLabel} (يشمل معونات الزواج المصروفة فعلياً فقط)`
            : 'نسبة كل بند من إجمالي مصروفات الصندوق'}
        </p>
      </div>

      {effectiveStatus !== 'ready' ? (
        <ChartStateShell
          status={effectiveStatus}
          errorMessage={errorMessage}
          emptyMessage="لا توجد مصروفات فعلية مطابقة للتصفية الحالية."
          onRetry={onRetry}
          heightClass="h-44"
        />
      ) : (
        <div className="space-y-3.5">
          {items.map((item, idx) => {
            const pct = sum > 0 ? Math.round((item.amount / sum) * 100) : 0;
            return (
              <div key={item.category}>
                <div className="flex items-center justify-between gap-2 text-xs mb-1.5">
                  <span className="font-semibold text-[#172B45] truncate">{item.category}</span>
                  <span className="text-[#4A5568] tabular-nums shrink-0">
                    <strong className="text-[#172B45]">{formatCurrency(item.amount)}</strong> ({pct}%)
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${Math.max(pct, 3)}%`,
                      backgroundColor: colors[idx % colors.length],
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function CollectionPerformanceChart({
  data,
  year,
  status = 'ready',
  errorMessage,
  onRetry,
}: {
  data: { month: string; due: number; collected: number; rate: number }[];
  year: number;
  status?: DashboardSectionStatus;
  errorMessage?: string;
  onRetry?: () => void;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const ySteps = [0, 25, 50, 75, 100];
  const hasAnyValues = data.some((d) => d.due > 0 || d.collected > 0);
  const maxMoney = Math.max(...data.map((d) => Math.max(d.due, d.collected)), 1);
  const activeItem = hoveredIdx !== null ? data[hoveredIdx] : null;

  const effectiveStatus: DashboardSectionStatus =
    status === 'loading' || status === 'error'
      ? status
      : data.length === 0 || !hasAnyValues
        ? 'empty'
        : 'ready';

  return (
    <div className="bg-white rounded-2xl border border-slate-200/85 p-4 sm:p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)] h-full flex flex-col justify-between min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
        <div className="min-w-0">
          <h3 className="text-base font-bold text-[#172B45] font-display">أداء التحصيل الشهري</h3>
          <p className="text-xs text-[#4A5568] mt-0.5 tabular-nums">
            المستحق الشهري مقابل المسدد ونسبة التحصيل — سنة {year}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-medium text-[#172B45]">
          <div className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#16A36A]" />
            <span>النسبة %</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#2878C8]/50" />
            <span>المستحق</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#127C51]" />
            <span>المسدد</span>
          </div>
        </div>
      </div>

      {effectiveStatus !== 'ready' ? (
        <ChartStateShell
          status={effectiveStatus}
          errorMessage={errorMessage}
          emptyMessage={`لا توجد مستحقات شهرية غير مستقبلية مسجلة لسنة ${year}.`}
          onRetry={onRetry}
          heightClass="h-56"
        />
      ) : (
        <>
          {activeItem && (
            <div className="mb-2.5 px-3 py-2 rounded-xl bg-[#EAF3FC] border border-[#2878C8]/25 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-[#123B70]">
                {activeItem.month} {year} — {activeItem.rate}%
              </span>
              <div className="flex flex-wrap items-center gap-3 tabular-nums">
                <span className="font-bold text-[#2878C8]">
                  المستحق: {formatCurrency(activeItem.due)}
                </span>
                <span className="font-bold text-[#127C51]">
                  المسدد: {formatCurrency(activeItem.collected)}
                </span>
              </div>
            </div>
          )}

          <p className="sm:hidden text-[11px] text-[#5A687A] mb-1.5">
            اضغط على أي شهر لعرض نسبة التحصيل أو مرّر أفقياً داخل المخطط
          </p>
          <div className="relative overflow-x-auto pb-1 -mx-1 px-1">
            <div className="min-w-[440px] sm:min-w-[480px]">
              <div className="relative h-52 sm:h-56 flex items-end gap-1.5 sm:gap-2 pt-5 pr-11 sm:pr-12 pl-2">
                {/* Y-axis grid lines */}
                <div className="absolute inset-0 right-12 left-2 top-5 bottom-7 pointer-events-none flex flex-col justify-between">
                  {[...ySteps].reverse().map((step) => (
                    <div
                      key={step}
                      className="relative flex items-center w-full border-t border-dashed border-slate-200"
                    >
                      <span className="absolute -right-12 text-[11px] text-[#4A5568] tabular-nums w-10 text-left">
                        {step}%
                      </span>
                    </div>
                  ))}
                </div>

                {/* Overlay SVG rate polyline */}
                <div className="absolute right-12 left-2 top-5 bottom-7 pointer-events-none z-10">
                  <svg className="w-full h-full overflow-visible" viewBox="0 0 540 200" preserveAspectRatio="none">
                    <polyline
                      fill="none"
                      stroke="#16A36A"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={data
                        .map((item, idx) => {
                          const stepW = 540 / Math.max(data.length, 1);
                          const x = stepW * idx + stepW / 2;
                          const y = (1 - Math.min(100, Math.max(0, item.rate)) / 100) * 190 + 5;
                          return `${x},${y}`;
                        })
                        .join(' ')}
                    />
                    {data.map((item, idx) => {
                      const stepW = 540 / Math.max(data.length, 1);
                      const x = stepW * idx + stepW / 2;
                      const y = (1 - Math.min(100, Math.max(0, item.rate)) / 100) * 190 + 5;
                      return (
                        <circle
                          key={item.month}
                          cx={x}
                          cy={y}
                          r={hoveredIdx === idx ? 5 : 3.5}
                          fill="#16A36A"
                          stroke="#FFFFFF"
                          strokeWidth="2"
                        />
                      );
                    })}
                  </svg>
                </div>

                {/* Monthly Columns */}
                {data.map((item, idx) => {
                  const dueH = Math.round((item.due / maxMoney) * 100);
                  const collectedH = Math.round((item.collected / maxMoney) * 100);
                  const isHovered = hoveredIdx === idx;

                  return (
                    <button
                      key={item.month}
                      type="button"
                      onMouseEnter={() => setHoveredIdx(idx)}
                      onMouseLeave={() => setHoveredIdx(null)}
                      onClick={() => setHoveredIdx((prev) => (prev === idx ? null : idx))}
                      className="relative flex-1 h-full flex flex-col justify-end items-center group cursor-pointer focus:outline-none"
                      aria-label={`${item.month}: نسبة التحصيل ${item.rate}%`}
                    >
                      {isHovered && (
                        <div className="hidden sm:block absolute -top-2 z-20 bg-[#123B70] text-white rounded-lg px-2.5 py-1.5 text-[11px] shadow-lg whitespace-nowrap pointer-events-none text-right">
                          <div className="font-bold mb-0.5">
                            {item.month} {year} ({item.rate}%)
                          </div>
                          <div className="tabular-nums text-[#93C5FD]">
                            المستحق: {formatCurrency(item.due)}
                          </div>
                          <div className="tabular-nums text-[#6EE7B7]">
                            المسدد: {formatCurrency(item.collected)}
                          </div>
                        </div>
                      )}

                      <div
                        className={`w-full h-[calc(100%-28px)] flex items-end justify-center gap-1 px-0.5 rounded-t-md transition-colors ${
                          isHovered ? 'bg-[#EAF3FC]/70' : ''
                        }`}
                      >
                        <div
                          className="w-2.5 sm:w-3 rounded-t-md bg-[#2878C8]/45 transition-all duration-150"
                          style={{ height: `${item.due > 0 ? Math.max(dueH, 4) : 0}%` }}
                        />
                        <div
                          className="w-2.5 sm:w-3 rounded-t-md bg-[#127C51] transition-all duration-150"
                          style={{ height: `${item.collected > 0 ? Math.max(collectedH, 4) : 0}%` }}
                        />
                      </div>
                      <span
                        className={`mt-2 h-5 text-[11px] font-medium whitespace-nowrap ${
                          isHovered ? 'text-[#123B70] font-bold' : 'text-[#4A5568]'
                        }`}
                      >
                        {item.month}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
