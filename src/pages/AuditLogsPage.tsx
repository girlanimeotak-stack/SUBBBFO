import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Filter,
  Clock,
  User,
  Shield,
  Eye,
  Loader2,
  X,
  RotateCcw,
  ChevronDown,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import type { DocumentSnapshot } from 'firebase/firestore';
import { AuditLog, AuditStatus, FundSettings, PageId, SystemUser } from '../types';
import { EmptyState, Modal, PageHeader, StatCard, StatusIndicator } from '../components/ui/SharedUI';
import { formatDisplayDate, getTodayIsoDate } from '../utils/formatters';
import {
  AUDIT_ACTION_LABELS as ACTION_LABELS,
  AUDIT_SECTION_LABELS,
  AuditLogFilterCriteria,
  filterAuditLogs,
  resolveAuditSection,
} from '../services/audit';

function formatDiffCell(val: any): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'نعم' : 'لا';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

export function AuditLogsPage({
  auditLogs,
  settings,
  currentUser: _currentUser,
  onNavigate,
  onLoadAuditLogsPage,
  onRefreshAuditLogs,
}: {
  auditLogs: AuditLog[];
  settings?: FundSettings;
  currentUser: SystemUser;
  onNavigate: (page: PageId) => void;
  onLoadAuditLogsPage?: (options?: {
    pageSize?: number;
    cursor?: DocumentSnapshot | null;
    filters?: AuditLogFilterCriteria;
    append?: boolean;
  }) => Promise<{ logs: AuditLog[]; lastDoc: DocumentSnapshot | null; hasMore: boolean }>;
  onRefreshAuditLogs?: () => Promise<void>;
}) {
  const [search, setSearch] = useState('');
  const [sectionFilter, setSectionFilter] = useState<string>('all');
  const [actionFilter, setActionFilter] = useState<string>('all');
  const [performedByFilter, setPerformedByFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | AuditStatus>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [detailLog, setDetailLog] = useState<AuditLog | null>(null);

  const [isInitialLoading, setIsInitialLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const cursorRef = useRef<DocumentSnapshot | null>(null);

  const activeDateFormat = settings?.dateFormat ?? 'YYYY-MM-DD';
  const todayIsoRiyadh = getTodayIsoDate();

  const loadFirstPage = async () => {
    if (!onLoadAuditLogsPage) return;
    setIsInitialLoading(true);
    cursorRef.current = null;
    try {
      const res = await onLoadAuditLogsPage({
        pageSize: 50,
        cursor: null,
        filters: {
          section: sectionFilter,
          action: actionFilter,
          performedByUid: performedByFilter,
          status: statusFilter,
        },
        append: false,
      });
      cursorRef.current = res.lastDoc;
      setHasMore(res.hasMore);
    } finally {
      setIsInitialLoading(false);
    }
  };

  useEffect(() => {
    if (onLoadAuditLogsPage) {
      loadFirstPage();
    }
    // Reload whenever server-queryable discrete filters change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sectionFilter, actionFilter, performedByFilter, statusFilter]);

  const handleLoadMore = async () => {
    if (!onLoadAuditLogsPage || !hasMore || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const res = await onLoadAuditLogsPage({
        pageSize: 50,
        cursor: cursorRef.current,
        filters: {
          section: sectionFilter,
          action: actionFilter,
          performedByUid: performedByFilter,
          status: statusFilter,
        },
        append: true,
      });
      cursorRef.current = res.lastDoc;
      setHasMore(res.hasMore);
    } finally {
      setIsLoadingMore(false);
    }
  };

  const handleRefresh = async () => {
    if (onLoadAuditLogsPage) {
      await loadFirstPage();
    } else if (onRefreshAuditLogs) {
      await onRefreshAuditLogs();
    }
  };

  const filteredLogs = useMemo(
    () =>
      filterAuditLogs(auditLogs, {
        search,
        section: sectionFilter,
        action: actionFilter,
        performedByUid: performedByFilter,
        status: statusFilter,
        fromDate,
        toDate,
      }),
    [auditLogs, search, sectionFilter, actionFilter, performedByFilter, statusFilter, fromDate, toDate]
  );

  const totalLogs = auditLogs.length;
  const uniqueActors = new Set(auditLogs.map((l) => l.performedByUid)).size;
  const uniqueActions = new Set(auditLogs.map((l) => l.action)).size;
  const todayLogs = auditLogs.filter(
    (l) => l.timestamp && getTodayIsoDate(l.timestamp) === todayIsoRiyadh
  ).length;

  const allActions = useMemo(
    () => [...new Set(auditLogs.map((l) => l.action))].sort(),
    [auditLogs]
  );
  const allActors = useMemo(
    () =>
      [...new Set(auditLogs.map((l) => l.performedByUid))].map((uid) => {
        const log = auditLogs.find((l) => l.performedByUid === uid);
        return {
          uid,
          name: log?.performedByName ?? 'غير معروف',
          role: log?.performedByRole ?? 'غير معروف',
        };
      }),
    [auditLogs]
  );

  const formatTimestamp = (ts: any): string =>
    formatDisplayDate(ts, activeDateFormat, { includeTime: true });

  const getActionLabel = (action: string): string => ACTION_LABELS[action] ?? action;

  const getSectionLabel = (log: AuditLog): string => {
    const sec = resolveAuditSection(log.action, log.targetEntityType, log.section);
    return AUDIT_SECTION_LABELS[sec] ?? sec;
  };

  const detailDiffRows = useMemo(() => {
    if (!detailLog) return [];
    const prev = detailLog.previousValues ?? {};
    const next = detailLog.newValues ?? {};
    const keys = Array.from(new Set([...Object.keys(prev), ...Object.keys(next)]));
    return keys.map((key) => ({
      field: key,
      before: formatDiffCell(prev[key]),
      after: formatDiffCell(next[key]),
      changed: formatDiffCell(prev[key]) !== formatDiffCell(next[key]),
    }));
  }, [detailLog]);

  const clearFilters = () => {
    setSearch('');
    setSectionFilter('all');
    setActionFilter('all');
    setPerformedByFilter('all');
    setStatusFilter('all');
    setFromDate('');
    setToDate('');
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      <PageHeader
        title="سجل التدقيق والعمليات"
        description="متابعة جميع العمليات الحساسة والتغييرات الإدارية في النظام مصنفة حسب القسم والمنفذ والحالة بتوقيت الرياض."
        action={
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            {(onLoadAuditLogsPage || onRefreshAuditLogs) && (
              <button
                type="button"
                onClick={handleRefresh}
                disabled={isInitialLoading}
                className="flex-1 sm:flex-initial min-h-[44px] inline-flex items-center justify-center gap-2 px-4 rounded-xl bg-[#EAF3FC] hover:bg-[#2878C8] text-[#123B70] hover:text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className={`w-4 h-4 ${isInitialLoading ? 'animate-spin' : ''}`} />
                <span>تحديث</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="flex-1 sm:flex-initial min-h-[44px] inline-flex items-center justify-center gap-2 px-4 rounded-xl bg-white border border-slate-200 hover:border-[#2878C8] text-[#172B45] text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
            >
              <span>التقارير</span>
            </button>
          </div>
        }
      />

      {/* KPIs */}
      <div className="grid grid-cols-1 min-[420px]:grid-cols-2 xl:grid-cols-4 gap-3.5 sm:gap-4">
        <StatCard
          title="السجلات المحملة"
          value={`${totalLogs.toLocaleString('en-US')} سجل`}
          subtitle={hasMore ? 'تتوفر دفعات أقدم للتحميل' : 'كل السجلات المطابقة محملة'}
          icon={Shield}
          accent="royal"
        />
        <StatCard
          title="المنفذون الفريدون"
          value={`${uniqueActors} مستخدم`}
          subtitle="قاموا بعمليات مسجلة"
          icon={User}
          accent="blue"
        />
        <StatCard
          title="أنواع العمليات"
          value={`${uniqueActions} نوع`}
          subtitle="مصنفة حسب الأقسام"
          icon={Filter}
          accent="green"
        />
        <StatCard
          title="عمليات اليوم (الرياض)"
          value={`${todayLogs} عملية`}
          subtitle={formatDisplayDate(todayIsoRiyadh, activeDateFormat)}
          icon={Clock}
          accent="amber"
        />
      </div>

      {/* Search & Structured Filters */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 sm:p-4 shadow-[0_1px_3px_rgba(18,59,112,0.04)] space-y-3 no-print">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="relative sm:col-span-2">
            <Search className="w-4 h-4 text-[#5A687A] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث في الوصف، السبب، المنفذ، المعرف، أو القيم..."
              className="w-full h-11 pr-10 pl-10 rounded-xl border border-slate-200 bg-[#F8FAFC] text-sm focus:bg-white focus:outline-none focus:border-[#2878C8]"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="مسح البحث"
                className="absolute left-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[#5A687A] hover:bg-slate-200/70 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <select
            value={sectionFilter}
            onChange={(e) => setSectionFilter(e.target.value)}
            className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs sm:text-sm font-medium focus:outline-none focus:border-[#2878C8]"
          >
            <option value="all">جميع الأقسام</option>
            {Object.entries(AUDIT_SECTION_LABELS).map(([secKey, label]) => (
              <option key={secKey} value={secKey}>
                {label}
              </option>
            ))}
          </select>

          <select
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs sm:text-sm font-medium focus:outline-none focus:border-[#2878C8]"
          >
            <option value="all">جميع أنواع العمليات</option>
            {allActions.map((action) => (
              <option key={action} value={action}>
                {getActionLabel(action)}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | AuditStatus)}
            className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs sm:text-sm font-medium focus:outline-none focus:border-[#2878C8]"
          >
            <option value="all">جميع الحالات</option>
            <option value="success">عمليات ناجحة فقط</option>
            <option value="failure">عمليات فاشلة فقط</option>
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div className="sm:col-span-2">
            <label className="block text-[11px] font-bold text-[#5A687A] mb-1">المنفذ</label>
            <select
              value={performedByFilter}
              onChange={(e) => setPerformedByFilter(e.target.value)}
              className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs sm:text-sm font-medium focus:outline-none focus:border-[#2878C8]"
            >
              <option value="all">جميع المنفذين</option>
              {allActors.map((actor) => (
                <option key={actor.uid} value={actor.uid}>
                  {actor.name} ({actor.role})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-bold text-[#5A687A] mb-1">من تاريخ (الرياض)</label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs sm:text-sm tabular-nums focus:outline-none focus:border-[#2878C8]"
            />
          </div>
          <div className="flex gap-2 items-end">
            <div className="flex-1">
              <label className="block text-[11px] font-bold text-[#5A687A] mb-1">إلى تاريخ (الرياض)</label>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs sm:text-sm tabular-nums focus:outline-none focus:border-[#2878C8]"
              />
            </div>
            <button
              type="button"
              onClick={clearFilters}
              title="إعادة ضبط الفلاتر"
              className="h-11 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-[#172B45] shrink-0 cursor-pointer"
            >
              ضبط
            </button>
          </div>
        </div>
      </div>

      {/* Desktop Table */}
      <div className="hidden md:block bg-white rounded-2xl border border-slate-200/80 shadow-[0_1px_3px_rgba(18,59,112,0.04)] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-slate-200 text-xs font-bold text-[#5A687A]">
                <th className="py-3.5 px-4">الوقت</th>
                <th className="py-3.5 px-4">القسم</th>
                <th className="py-3.5 px-4">نوع العملية</th>
                <th className="py-3.5 px-4">الحالة</th>
                <th className="py-3.5 px-4">المنفذ</th>
                <th className="py-3.5 px-4">الوصف / التفاصيل</th>
                <th className="py-3.5 px-4 text-center">عرض</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {isInitialLoading && auditLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center">
                    <Loader2 className="w-6 h-6 animate-spin text-[#2878C8] mx-auto mb-2" />
                    <div className="text-xs text-[#5A687A]">جاري تحميل سجلات التدقيق...</div>
                  </td>
                </tr>
              ) : filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-6">
                    <EmptyState
                      icon={Shield}
                      title="لا توجد سجلات مطابقة"
                      description="جرّب تغيير القسم أو الحالة أو النطاق الزمني أو تحميل دفعة أقدم."
                    />
                  </td>
                </tr>
              ) : (
                filteredLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-[#F8FAFC]">
                    <td className="py-3.5 px-4 whitespace-nowrap text-xs tabular-nums text-[#4A5568]">
                      <div>{formatTimestamp(log.timestamp)}</div>
                      {log.businessDate && log.businessDate !== getTodayIsoDate(log.timestamp) && (
                        <div className="text-[10px] text-[#2878C8] font-medium mt-0.5">
                          تاريخ مالي: {formatDisplayDate(log.businessDate, activeDateFormat)}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap text-xs font-semibold text-[#5A687A]">
                      {getSectionLabel(log)}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span className="inline-flex items-center px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-[#EAF3FC] text-[#123B70]">
                        {getActionLabel(log.action)}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap text-xs">
                      <StatusIndicator
                        label={log.status === 'failure' ? 'فشل' : 'ناجح'}
                        tone={log.status === 'failure' ? 'danger' : 'success'}
                      />
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <div className="font-semibold text-[#123B70] text-xs">{log.performedByName}</div>
                      <div className="text-[11px] text-[#5A687A]">{log.performedByRole}</div>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-[#172B45] max-w-xs truncate">
                      {log.description || log.reason || JSON.stringify(log.details ?? {}).slice(0, 80)}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap text-center">
                      <button
                        type="button"
                        onClick={() => setDetailLog(log)}
                        title="عرض التفاصيل الكاملة"
                        aria-label="عرض التفاصيل الكاملة"
                        className="w-9 h-9 rounded-lg inline-flex items-center justify-center text-[#2878C8] hover:bg-[#EAF3FC] transition-colors cursor-pointer"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Mobile Cards */}
      <div className="md:hidden space-y-3">
        {isInitialLoading && auditLogs.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200/80 p-8 text-center">
            <Loader2 className="w-6 h-6 animate-spin text-[#2878C8] mx-auto mb-2" />
            <div className="text-xs text-[#5A687A]">جاري تحميل السجلات...</div>
          </div>
        ) : filteredLogs.length === 0 ? (
          <EmptyState
            icon={Shield}
            title="لا توجد سجلات مطابقة"
            description="جرّب تغيير معايير البحث أو النطاق الزمني."
          />
        ) : (
          filteredLogs.map((log) => (
            <div
              key={log.id}
              className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-[0_1px_3px_rgba(18,59,112,0.04)] space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="inline-flex items-center px-2 py-0.5 rounded-lg text-[11px] font-semibold bg-[#EAF3FC] text-[#123B70]">
                      {getActionLabel(log.action)}
                    </span>
                    <StatusIndicator
                      label={log.status === 'failure' ? 'فشل' : 'ناجح'}
                      tone={log.status === 'failure' ? 'danger' : 'success'}
                    />
                  </div>
                  <div className="text-xs font-bold text-[#123B70] mt-1">{log.performedByName} · {log.performedByRole}</div>
                  <div className="text-[11px] text-[#5A687A] tabular-nums mt-0.5">
                    تسجيل: {formatTimestamp(log.timestamp)}
                    {log.businessDate && log.businessDate !== getTodayIsoDate(log.timestamp) && (
                      <span className="text-[#2878C8] font-medium mr-1.5">
                        · مالي: {formatDisplayDate(log.businessDate, activeDateFormat)}
                      </span>
                    )}
                  </div>
                </div>
                <span className="text-[11px] font-semibold text-[#5A687A] shrink-0">
                  {getSectionLabel(log)}
                </span>
              </div>

              {(log.description || log.reason) && (
                <div className="text-xs text-[#172B45] p-2.5 rounded-xl bg-[#F8FAFC]">
                  {log.description || log.reason}
                </div>
              )}

              <button
                type="button"
                onClick={() => setDetailLog(log)}
                className="w-full min-h-[44px] rounded-xl bg-[#EAF3FC] hover:bg-[#2878C8] text-[#123B70] hover:text-white text-xs font-bold cursor-pointer inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <Eye className="w-4 h-4" />
                <span>عرض التفاصيل والمقارنة</span>
              </button>
            </div>
          ))
        )}
      </div>

      {/* Pagination Load More */}
      {onLoadAuditLogsPage && hasMore && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={handleLoadMore}
            disabled={isLoadingMore}
            className="min-h-[44px] px-6 rounded-xl bg-white border border-slate-200 hover:border-[#2878C8] text-[#123B70] text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer disabled:opacity-50"
          >
            {isLoadingMore ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>جاري تحميل دفعة إضافية...</span>
              </>
            ) : (
              <>
                <ChevronDown className="w-4 h-4" />
                <span>تحميل المزيد من السجلات</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* View Audit Log Detail Modal */}
      <Modal
        isOpen={Boolean(detailLog)}
        onClose={() => setDetailLog(null)}
        title="تفاصيل عملية التدقيق"
        subtitle={detailLog ? `${getActionLabel(detailLog.action)} — ${getSectionLabel(detailLog)}` : undefined}
        size="lg"
      >
        {detailLog && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 p-4 rounded-xl bg-[#F8FAFC] border border-slate-200/80 text-xs">
              <div>
                <div className="text-[11px] text-[#5A687A] mb-0.5">القسم ونوع العملية</div>
                <div className="font-semibold text-[#123B70]">
                  {getSectionLabel(detailLog)} · {getActionLabel(detailLog.action)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#5A687A] mb-0.5">الوقت (توقيت الرياض)</div>
                <div className="font-semibold text-[#172B45] tabular-nums">{formatTimestamp(detailLog.timestamp)}</div>
              </div>
              <div>
                <div className="text-[11px] text-[#5A687A] mb-0.5">المنفذ</div>
                <div className="font-semibold text-[#172B45]">
                  {detailLog.performedByName} ({detailLog.performedByRole})
                </div>
                <div className="text-[10px] font-mono text-[#5A687A] mt-0.5 break-all" dir="ltr">
                  UID: {detailLog.performedByUid || '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#5A687A] mb-1">حالة التنفيذ</div>
                <div className="inline-flex items-center gap-1.5 font-semibold">
                  {detailLog.status === 'failure' ? (
                    <>
                      <AlertCircle className="w-4 h-4 text-[#DC5555]" />
                      <span className="text-[#B83838]">فشلت العملية</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-[#16A36A]" />
                      <span className="text-[#127C51]">تمت بنجاح</span>
                    </>
                  )}
                </div>
              </div>
              <div className="sm:col-span-2 pt-2 border-t border-slate-200/70">
                <span className="text-[11px] text-[#5A687A]">المعرف الفريد للسجل: </span>
                <span className="font-mono text-[11px] text-[#172B45] break-all" dir="ltr">
                  {detailLog.id}
                </span>
              </div>
            </div>

            {(detailLog.description || detailLog.reason || detailLog.businessDate) && (
              <div className="p-4 rounded-xl bg-[#F8FAFC] border border-slate-200/80 text-xs space-y-2">
                {detailLog.description && (
                  <div>
                    <span className="text-[#5A687A] font-bold">الوصف: </span>
                    <span className="text-[#172B45]">{detailLog.description}</span>
                  </div>
                )}
                {detailLog.reason && (
                  <div>
                    <span className="text-[#5A687A] font-bold">السبب / المبرر: </span>
                    <span className="text-[#172B45]">{detailLog.reason}</span>
                  </div>
                )}
                {detailLog.businessDate && (
                  <div>
                    <span className="text-[#5A687A] font-bold">تاريخ العملية المحاسبي: </span>
                    <span className="text-[#172B45] tabular-nums">
                      {formatDisplayDate(detailLog.businessDate, activeDateFormat)}
                    </span>
                  </div>
                )}
              </div>
            )}

            {detailLog.targetEntityType && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 p-4 rounded-xl bg-[#F8FAFC] border border-slate-200/80 text-xs">
                <div>
                  <div className="text-[11px] text-[#5A687A] mb-0.5">نوع الكيان المتأثر</div>
                  <div className="font-semibold text-[#172B45]">{detailLog.targetEntityType}</div>
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] text-[#5A687A] mb-0.5">معرف الكيان</div>
                  <div className="font-mono text-[#172B45] tabular-nums break-all">
                    {detailLog.targetEntityId ?? '—'}
                  </div>
                </div>
              </div>
            )}

            {detailDiffRows.length > 0 && (
              <div>
                <div className="text-xs font-bold text-[#172B45] mb-2">مقارنة القيم (قبل / بعد التعديل)</div>
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-right text-xs border-collapse">
                    <thead>
                      <tr className="bg-[#F8FAFC] border-b border-slate-200 text-[#5A687A]">
                        <th className="py-2 px-3">الحقل</th>
                        <th className="py-2 px-3">القيمة السابقة</th>
                        <th className="py-2 px-3">القيمة الجديدة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {detailDiffRows.map((row) => (
                        <tr key={row.field} className={row.changed ? 'bg-amber-50/40' : ''}>
                          <td className="py-2 px-3 font-mono font-semibold text-[#123B70]">{row.field}</td>
                          <td className="py-2 px-3 text-[#B83838] break-all">{row.before}</td>
                          <td className="py-2 px-3 text-[#127C51] font-semibold break-all">{row.after}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div>
              <div className="text-xs font-bold text-[#172B45] mb-2">البيانات التفصيلية (منقحة أمنياً)</div>
              <pre
                className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-[11px] overflow-x-auto max-h-56 text-left"
                dir="ltr"
              >
                {JSON.stringify(detailLog.details, null, 2)}
              </pre>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setDetailLog(null)}
                className="w-full sm:w-auto min-h-[44px] px-5 rounded-xl bg-[#2878C8] hover:bg-[#123B70] text-white text-xs font-bold cursor-pointer inline-flex items-center justify-center"
              >
                إغلاق
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
