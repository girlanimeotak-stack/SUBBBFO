import React from 'react';
import { LogoMark } from '../ui/SharedUI';
import { formatCurrency, getTodayArabicDate } from '../../utils/formatters';
import {
  ReportExportDataset,
  buildDynamicExcelPayload,
} from '../../utils/reportEngine';

export type { ReportExportDataset };
export { buildDynamicExcelPayload };

function formatCellForPrint(
  val: string | number,
  colType: string | undefined,
  currency: string
): string {
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '0';
    if (colType === 'currency') {
      return formatCurrency(val, currency);
    }
    return val.toLocaleString('en-US');
  }
  const str = String(val ?? '').trim();
  return str || '—';
}

/** Dedicated RTL formal document rendered for print fallback / HTML inspection */
export function TailoredPdfDocument({ data }: { data: ReportExportDataset }) {
  const payload = buildDynamicExcelPayload(data);
  const yearLabel =
    data.selectedYear === 'all' ? 'جميع السنوات' : String(data.selectedYear);
  const cur = data.settings.currency || 'ر.س';

  return (
    <div
      dir="rtl"
      className="bg-white text-[#172B45] p-8 space-y-6 w-[920px]"
    >
      {/* Identity Header */}
      <div className="flex items-start justify-between gap-4 pb-5 border-b-2 border-[#123B70]/20">
        <div className="flex items-center gap-3.5">
          <LogoMark size={52} />
          <div>
            <div className="text-xl font-extrabold text-[#123B70]">
              {data.settings.fundName} – {data.settings.subName}
            </div>
            <div className="text-base font-bold text-[#2878C8] mt-0.5">
              {data.activeReportLabel}
            </div>
          </div>
        </div>
        <div className="text-xs text-[#4A5568] text-left space-y-1 tabular-nums">
          <div>
            السنة المالية: <strong className="text-[#172B45]">{yearLabel}</strong>
          </div>
          <div>
            الفترة:{' '}
            <strong className="text-[#172B45]">
              {data.fromDate || 'البداية'} إلى {data.toDate || 'الآن'}
            </strong>
          </div>
          <div>
            النطاق: <strong className="text-[#172B45]">{data.groupLabel}</strong>
          </div>
          <div>تاريخ الإنشاء: {getTodayArabicDate()}</div>
        </div>
      </div>

      {/* Statistical Summary */}
      {payload.summaryRows.length > 0 && (
        <div className="grid grid-cols-4 gap-3">
          {payload.summaryRows.map((kpi) => (
            <div
              key={kpi.label}
              className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200"
            >
              <div className="text-[11px] font-semibold text-[#5A687A]">
                {kpi.label.replace(` (${cur})`, '')}
              </div>
              <div className="text-base font-bold text-[#123B70] mt-1 tabular-nums">
                {typeof kpi.value === 'number' && !kpi.label.includes('عدد')
                  ? formatCurrency(kpi.value, cur)
                  : kpi.value}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Main Dynamic Table */}
      <div className="space-y-2">
        <table className="w-full text-right border-collapse text-xs">
          <thead>
            <tr className="bg-[#123B70] text-white font-bold">
              {payload.headers.map((h, i) => (
                <th key={i} className="py-2.5 px-3 border border-[#123B70]">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {payload.rows.length === 0 ? (
              <tr>
                <td
                  colSpan={Math.max(1, payload.headers.length)}
                  className="py-6 text-center text-[#5A687A]"
                >
                  لا توجد سجلات مطابقة لمعايير التصفية المختارة.
                </td>
              </tr>
            ) : (
              payload.rows.map((row, rIdx) => (
                <tr key={rIdx} className={rIdx % 2 === 1 ? 'bg-[#F8FAFC]' : 'bg-white'}>
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className="py-2.5 px-3 border-b border-slate-200 tabular-nums"
                    >
                      {formatCellForPrint(cell, payload.columnTypes?.[cIdx], cur)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
          {payload.totalsRow && payload.rows.length > 0 && (
            <tfoot>
              <tr className="bg-[#EAF3FC] font-extrabold text-[#123B70]">
                {payload.totalsRow.map((cell, i) => (
                  <td key={i} className="py-2.5 px-3 border-t-2 border-[#123B70] tabular-nums">
                    {cell === ''
                      ? ''
                      : formatCellForPrint(cell, payload.columnTypes?.[i], cur)}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {/* Selected Extra Sub-Tables */}
      {payload.extraSheets?.map((sheet) => (
        <div key={sheet.sheetName} className="space-y-2 pt-3 border-t border-slate-200">
          <h4 className="text-sm font-bold text-[#123B70]">{sheet.sheetName}</h4>
          <table className="w-full text-right border-collapse text-xs">
            <thead>
              <tr className="bg-[#2878C8] text-white font-bold">
                {sheet.headers.map((h, i) => (
                  <th key={i} className="py-2 px-2.5 border border-[#2878C8]">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {sheet.rows.map((row, rIdx) => (
                <tr key={rIdx} className={rIdx % 2 === 1 ? 'bg-[#F8FAFC]' : 'bg-white'}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="py-2 px-2.5 border-b border-slate-200 tabular-nums">
                      {formatCellForPrint(cell, sheet.columnTypes?.[cIdx], cur)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            {sheet.totalsRow && sheet.rows.length > 0 && (
              <tfoot>
                <tr className="bg-[#EAF3FC] font-extrabold text-[#123B70]">
                  {sheet.totalsRow.map((cell, i) => (
                    <td key={i} className="py-2 px-2.5 border-t-2 border-[#2878C8] tabular-nums">
                      {cell === ''
                        ? ''
                        : formatCellForPrint(cell, sheet.columnTypes?.[i], cur)}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      ))}

      {/* Footer Signature */}
      <div className="pt-5 border-t border-slate-200 flex items-center justify-between text-xs text-[#5A687A]">
        <div>
          وثيقة صادرة إلكترونياً من نظام {data.settings.fundName} – {data.settings.subName}
        </div>
        <div className="flex items-center gap-6 font-bold text-[#172B45]">
          <span>المُصدر: {data.currentUser.name}</span>
          <span>الختم والاعتماد: إدارة الصندوق</span>
        </div>
      </div>
    </div>
  );
}
