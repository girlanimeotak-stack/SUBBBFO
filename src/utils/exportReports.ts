import * as XLSX from 'xlsx';
import { jsPDF, type jsPDFOptions } from 'jspdf';
import html2canvas from 'html2canvas-pro';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { shapeArabicForPdf, wrapArabicTextLines } from './arabicPdfShaper';

export type ExcelColumnType = 'text' | 'currency' | 'integer' | 'date';

export interface ExcelSummaryRow {
  label: string;
  value: string | number;
}

export interface ReportExcelSheet {
  sheetName: string;
  title: string;
  metaLines?: string[];
  summaryRows?: ExcelSummaryRow[];
  headers: string[];
  rows: (string | number)[][];
  totalsRow?: (string | number)[];
  columnTypes?: ExcelColumnType[];
}

export interface GeneratedExportFile {
  blob: Blob;
  bytes: Uint8Array;
  filename: string;
  mimeType: string;
  pageCount?: number;
}

export interface VectorPdfExportOptions {
  filename: string;
  title: string;
  subtitle: string;
  dateLabel?: string;
  metaLines: string[];
  summaryRows: ExcelSummaryRow[];
  headers: string[];
  rows: (string | number)[][];
  totalsRow?: (string | number)[];
  extraSheets?: ReportExcelSheet[];
  currency?: string;
  issuerName?: string;
  orientation?: 'portrait' | 'landscape' | 'auto';
  pageSize?: 'a4' | 'a3' | 'letter';
  fonts?: {
    regularBase64: string;
    boldBase64: string;
  };
}

const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseIsoDateToUtcDate(iso: string): Date | null {
  if (!ISO_DATE_ONLY_RE.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return null;
  const dt = new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function inferColumnTypes(spec: ReportExcelSheet): ExcelColumnType[] {
  if (spec.columnTypes && spec.columnTypes.length === spec.headers.length) {
    return spec.columnTypes;
  }
  return spec.headers.map((header, colIdx) => {
    const h = String(header || '');
    if (h.includes('تاريخ') || h.includes('التاريخ')) {
      return 'date';
    }
    if (
      h.includes('السنة') ||
      h.includes('عدد') ||
      h.includes('المسددون') ||
      h.includes('متأخر')
    ) {
      // Check if sample row has numbers
      const sample = spec.rows.find((r) => r[colIdx] !== '' && r[colIdx] !== undefined);
      if (sample && typeof sample[colIdx] === 'number' && Number.isInteger(sample[colIdx])) {
        return 'integer';
      }
    }
    if (
      h.includes('المبلغ') ||
      h.includes('ر.س') ||
      h.includes('المطلوب') ||
      h.includes('المدفوع') ||
      h.includes('المتبقي') ||
      h.includes('الرصيد') ||
      h.includes('القيمة') ||
      h.includes('التأسيس') ||
      h.includes('الشهري') ||
      h.includes('المعتمد') ||
      h.includes('المصروف') ||
      h.includes('المحصل') ||
      h.includes('الداخل') ||
      h.includes('الخارج') ||
      h.includes('الصافي') ||
      h.includes('النصيب')
    ) {
      return 'currency';
    }
    return 'text';
  });
}

interface BuiltWorksheetMeta {
  ws: XLSX.WorkSheet;
  freezeRows: number;
  colCount: number;
  cellStyles: Record<string, number>;
  rowHeights: Record<number, number>;
}

function sanitizeExcelStringCell(val: string): string {
  // Neutralize spreadsheet formula injection (including leading tab/CR/LF) while preserving Arabic text and dash placeholders
  if (/^[\t\r\n]*[=+@]/.test(val) || /^[\t\r\n]*-[A-Za-z0-9(]/.test(val)) {
    return `'${val}`;
  }
  return val;
}

function dateToExcelSerialUtc(dt: Date): number {
  const utcMidnight = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
  const excelEpoch = Date.UTC(1899, 11, 30);
  return Math.round((utcMidnight - excelEpoch) / 86400000);
}

// Style indices matching EXCEL_STYLES_XML <cellXfs> below
const XFS = {
  DEFAULT_TEXT: 0,
  DEFAULT_CURRENCY: 1,
  DEFAULT_DATE: 2,
  TITLE_BANNER: 3,
  META_BANNER: 4,
  KPI_LABEL: 5,
  KPI_CURRENCY: 6,
  KPI_INTEGER: 7,
  KPI_TEXT: 8,
  TABLE_HEADER: 9,
  DATA_TEXT_EVEN: 10,
  DATA_TEXT_ODD: 11,
  DATA_CURRENCY_EVEN: 12,
  DATA_CURRENCY_ODD: 13,
  DATA_NEG_CURRENCY_EVEN: 14,
  DATA_NEG_CURRENCY_ODD: 15,
  DATA_INT_EVEN: 16,
  DATA_INT_ODD: 17,
  DATA_DATE_EVEN: 18,
  DATA_DATE_ODD: 19,
  TOTALS_TEXT: 20,
  TOTALS_CURRENCY: 21,
  TOTALS_INT: 22,
  EMPTY_PLACEHOLDER: 23,
} as const;

const EXCEL_STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="3">
    <numFmt numFmtId="164" formatCode="#,##0.00"/>
    <numFmt numFmtId="165" formatCode="#,##0"/>
    <numFmt numFmtId="166" formatCode="yyyy-mm-dd"/>
  </numFmts>
  <fonts count="8">
    <font><sz val="11"/><color rgb="FF172B45"/><name val="Tahoma"/></font>
    <font><b/><sz val="13"/><color rgb="FFFFFFFF"/><name val="Tahoma"/></font>
    <font><sz val="10"/><color rgb="FF123B70"/><name val="Tahoma"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Tahoma"/></font>
    <font><b/><sz val="9.5"/><color rgb="FF475569"/><name val="Tahoma"/></font>
    <font><b/><sz val="11"/><color rgb="FF123B70"/><name val="Tahoma"/></font>
    <font><b/><sz val="11"/><color rgb="FFB83838"/><name val="Tahoma"/></font>
    <font><sz val="11"/><color rgb="FF64748B"/><name val="Tahoma"/></font>
  </fonts>
  <fills count="6">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF123B70"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEAF3FC"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/></patternFill></fill>
  </fills>
  <borders count="5">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom></border>
    <border><left style="thin"><color rgb="FF1E4E8C"/></left><right style="thin"><color rgb="FF1E4E8C"/></right><top style="thin"><color rgb="FF123B70"/></top><bottom style="thin"><color rgb="FF123B70"/></bottom></border>
    <border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="medium"><color rgb="FF123B70"/></top><bottom style="medium"><color rgb="FF123B70"/></bottom></border>
    <border><left style="thin"><color rgb="FFBFDBFE"/></left><right style="thin"><color rgb="FFBFDBFE"/></right><top style="thin"><color rgb="FFBFDBFE"/></top><bottom style="thin"><color rgb="FFBFDBFE"/></bottom></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="24">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="4" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="4" fillId="3" borderId="4" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="5" fillId="5" borderId="4" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="165" fontId="5" fillId="5" borderId="4" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="0" fontId="5" fillId="5" borderId="4" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="3" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="164" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="164" fontId="6" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="164" fontId="6" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="165" fontId="0" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="165" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="166" fontId="0" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="166" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="0" fontId="5" fillId="3" borderId="3" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="5" fillId="3" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="165" fontId="5" fillId="3" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
    <xf numFmtId="0" fontId="7" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
  <dxfs count="0"/>
  <tableStyles count="0" defaultTableStyle="TableStyleMedium9" defaultPivotStyle="PivotStyleMedium4"/>
</styleSheet>`;

function buildWorksheetFromSheetSpec(spec: ReportExcelSheet): BuiltWorksheetMeta {
  const colTypes = inferColumnTypes(spec);
  const colCount = Math.max(2, spec.headers.length);
  const aoa: (string | number)[][] = [];
  const merges: XLSX.Range[] = [];
  const cellStyles: Record<string, number> = {};
  const rowHeights: Record<number, number> = {};

  const setRangeStyle = (row0: number, startCol: number, endCol: number, styleId: number) => {
    for (let c = startCol; c <= endCol; c++) {
      cellStyles[XLSX.utils.encode_cell({ r: row0, c })] = styleId;
    }
  };

  // 1. Merged Title Banner across full table width
  const titleRowIdx = aoa.length;
  aoa.push([sanitizeExcelStringCell(spec.title), ...Array(colCount - 1).fill('')]);
  merges.push({ s: { r: titleRowIdx, c: 0 }, e: { r: titleRowIdx, c: colCount - 1 } });
  setRangeStyle(titleRowIdx, 0, colCount - 1, XFS.TITLE_BANNER);
  rowHeights[titleRowIdx + 1] = 30;

  // 2. Compact Merged Metadata Lines (grouped neatly into <=3 rows so frozen pane stays comfortable)
  if (spec.metaLines && spec.metaLines.length > 0) {
    const cleanMeta = spec.metaLines.map((l) => l.trim()).filter(Boolean);
    const compactMeta: string[] = [];
    for (let i = 0; i < cleanMeta.length; i += 2) {
      compactMeta.push(
        cleanMeta[i + 1] ? `${cleanMeta[i]}   |   ${cleanMeta[i + 1]}` : cleanMeta[i]
      );
    }
    compactMeta.forEach((line) => {
      const mr = aoa.length;
      aoa.push([sanitizeExcelStringCell(line), ...Array(colCount - 1).fill('')]);
      merges.push({ s: { r: mr, c: 0 }, e: { r: mr, c: colCount - 1 } });
      setRangeStyle(mr, 0, colCount - 1, XFS.META_BANNER);
      rowHeights[mr + 1] = line.length > 90 ? 28 : 22;
    });
  }

  // 3. KPI Summary Strip (placed horizontally across columns when possible so Column A stays natural)
  if (spec.summaryRows && spec.summaryRows.length > 0) {
    const kpis = spec.summaryRows.slice(0, 6);
    if (colCount >= kpis.length) {
      const labelRowIdx = aoa.length;
      const valueRowIdx = labelRowIdx + 1;
      const labelRow: (string | number)[] = Array(colCount).fill('');
      const valueRow: (string | number)[] = Array(colCount).fill('');
      kpis.forEach((k, idx) => {
        labelRow[idx] = sanitizeExcelStringCell(k.label);
        valueRow[idx] =
          typeof k.value === 'string' ? sanitizeExcelStringCell(k.value) : k.value;
      });
      aoa.push(labelRow);
      aoa.push(valueRow);
      rowHeights[labelRowIdx + 1] = 22;
      rowHeights[valueRowIdx + 1] = 24;
      kpis.forEach((k, idx) => {
        cellStyles[XLSX.utils.encode_cell({ r: labelRowIdx, c: idx })] = XFS.KPI_LABEL;
        const valAddr = XLSX.utils.encode_cell({ r: valueRowIdx, c: idx });
        if (typeof k.value === 'number') {
          cellStyles[valAddr] =
            k.label.includes('عدد') && Number.isInteger(k.value)
              ? XFS.KPI_INTEGER
              : XFS.KPI_CURRENCY;
        } else {
          cellStyles[valAddr] = XFS.KPI_TEXT;
        }
      });
    } else {
      const kHdrIdx = aoa.length;
      aoa.push(['ملخص المؤشرات', 'القيمة', ...Array(colCount - 2).fill('')]);
      setRangeStyle(kHdrIdx, 0, 1, XFS.KPI_LABEL);
      rowHeights[kHdrIdx + 1] = 21;
      kpis.forEach((k) => {
        const rIdx = aoa.length;
        aoa.push([
          sanitizeExcelStringCell(k.label),
          typeof k.value === 'string' ? sanitizeExcelStringCell(k.value) : k.value,
          ...Array(colCount - 2).fill(''),
        ]);
        cellStyles[XLSX.utils.encode_cell({ r: rIdx, c: 0 })] = XFS.DATA_TEXT_ODD;
        cellStyles[XLSX.utils.encode_cell({ r: rIdx, c: 1 })] =
          typeof k.value === 'number'
            ? k.label.includes('عدد') && Number.isInteger(k.value)
              ? XFS.KPI_INTEGER
              : XFS.KPI_CURRENCY
            : XFS.KPI_TEXT;
        rowHeights[rIdx + 1] = 21;
      });
    }
  }

  // Blank visual separator before main data table
  const spacerIdx = aoa.length;
  aoa.push([]);
  rowHeights[spacerIdx + 1] = 10;

  // 4. Table Header Row
  const headerRowIdx0 = aoa.length;
  const paddedHeaders = [
    ...spec.headers.map((h) => sanitizeExcelStringCell(String(h ?? ''))),
    ...Array(Math.max(0, colCount - spec.headers.length)).fill(''),
  ];
  aoa.push(paddedHeaders);
  setRangeStyle(headerRowIdx0, 0, colCount - 1, XFS.TABLE_HEADER);
  rowHeights[headerRowIdx0 + 1] = 28;

  // 5. Data Rows (with Excel serial dates, real numeric values, and alternating RTL styles)
  const dataStartRowIdx0 = aoa.length;
  const dateCellAddrs = new Set<string>();

  if (spec.rows.length === 0) {
    const emptyIdx = aoa.length;
    aoa.push([
      'لا توجد سجلات مطابقة لمعايير التصفية المختارة.',
      ...Array(colCount - 1).fill(''),
    ]);
    merges.push({ s: { r: emptyIdx, c: 0 }, e: { r: emptyIdx, c: colCount - 1 } });
    setRangeStyle(emptyIdx, 0, colCount - 1, XFS.EMPTY_PLACEHOLDER);
    rowHeights[emptyIdx + 1] = 26;
  } else {
    spec.rows.forEach((row, rOffset) => {
      const row0 = aoa.length;
      const isOdd = rOffset % 2 === 1;
      let maxCellLines = 1;

      const typedRow: (string | number)[] = Array.from({ length: colCount }, (_, colIdx) => {
        const val = row[colIdx];
        const addr = XLSX.utils.encode_cell({ r: row0, c: colIdx });

        if (colTypes[colIdx] === 'date' && typeof val === 'string') {
          const dt = parseIsoDateToUtcDate(val.trim());
          if (dt) {
            dateCellAddrs.add(addr);
            cellStyles[addr] = isOdd ? XFS.DATA_DATE_ODD : XFS.DATA_DATE_EVEN;
            return dateToExcelSerialUtc(dt);
          }
        }

        if (typeof val === 'number' && Number.isFinite(val)) {
          if (colTypes[colIdx] === 'integer') {
            cellStyles[addr] = isOdd ? XFS.DATA_INT_ODD : XFS.DATA_INT_EVEN;
          } else if (val < 0) {
            cellStyles[addr] = isOdd ? XFS.DATA_NEG_CURRENCY_ODD : XFS.DATA_NEG_CURRENCY_EVEN;
          } else {
            cellStyles[addr] = isOdd ? XFS.DATA_CURRENCY_ODD : XFS.DATA_CURRENCY_EVEN;
          }
          return val;
        }

        const cleanStr = sanitizeExcelStringCell(
          val !== undefined && val !== null && String(val).trim() !== '' ? String(val) : '—'
        );
        cellStyles[addr] =
          cleanStr === '—'
            ? XFS.EMPTY_PLACEHOLDER
            : isOdd
              ? XFS.DATA_TEXT_ODD
              : XFS.DATA_TEXT_EVEN;
        const lineEstimate = Math.max(
          cleanStr.split(/\r?\n/).length,
          Math.ceil(cleanStr.length / 36)
        );
        maxCellLines = Math.max(maxCellLines, Math.min(4, lineEstimate));
        return cleanStr;
      });

      aoa.push(typedRow);
      rowHeights[row0 + 1] = Math.max(22, maxCellLines * 15 + 6);
    });
  }

  const dataEndRowIdx0 = Math.max(headerRowIdx0, aoa.length - 1);

  // 6. Totals Row
  if (spec.totalsRow && spec.totalsRow.length > 0) {
    const totalsRow0 = aoa.length;
    const totalsTyped = Array.from({ length: colCount }, (_, colIdx) => {
      const val = spec.totalsRow?.[colIdx];
      const addr = XLSX.utils.encode_cell({ r: totalsRow0, c: colIdx });
      if (typeof val === 'number' && Number.isFinite(val)) {
        cellStyles[addr] =
          colTypes[colIdx] === 'integer' ? XFS.TOTALS_INT : XFS.TOTALS_CURRENCY;
        return val;
      }
      cellStyles[addr] = XFS.TOTALS_TEXT;
      return val !== undefined && val !== null ? sanitizeExcelStringCell(String(val)) : '';
    });
    aoa.push(totalsTyped);
    rowHeights[totalsRow0 + 1] = 26;
  }

  const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: false });
  ws['!views'] = [{ rightToLeft: true }];
  if (merges.length > 0) {
    ws['!merges'] = merges;
  }

  // Tag number formats on SheetJS cells cleanly (dates get yyyy-mm-dd so SheetJS cellDates:true reads them back as Date)
  dateCellAddrs.forEach((addr) => {
    const cell = ws[addr];
    if (cell) {
      cell.t = 'n';
      cell.z = 'yyyy-mm-dd';
    }
  });

  // Enable Excel AutoFilter over the table header + data rows
  if (spec.headers.length > 0 && spec.rows.length > 0) {
    const startRef = XLSX.utils.encode_cell({ r: headerRowIdx0, c: 0 });
    const endRef = XLSX.utils.encode_cell({
      r: dataEndRowIdx0,
      c: spec.headers.length - 1,
    });
    ws['!autofilter'] = { ref: `${startRef}:${endRef}` };
  }

  // Arabic-aware column widths derived strictly from table content & compact KPI cells
  const tableRowsOnly = [
    spec.headers,
    ...spec.rows,
    ...(spec.totalsRow ? [spec.totalsRow] : []),
  ];
  ws['!cols'] = Array.from({ length: colCount }, (_, colIdx) => {
    const tableMaxLen = tableRowsOnly.reduce((max, r) => {
      const raw = r[colIdx];
      const str =
        typeof raw === 'number'
          ? raw.toLocaleString('en-US', { maximumFractionDigits: 2 })
          : String(raw ?? '');
      return Math.max(max, str.length);
    }, 0);
    const kpiBonus =
      colCount >= (spec.summaryRows?.length ?? 99) && spec.summaryRows?.[colIdx]
        ? Math.min(26, spec.summaryRows[colIdx].label.length)
        : 0;
    const rawWch = Math.ceil(Math.max(tableMaxLen, kpiBonus) * 1.18 + 5);
    return { wch: Math.min(46, Math.max(13, rawWch)) };
  });

  return {
    ws,
    freezeRows: headerRowIdx0 + 1,
    colCount,
    cellStyles,
    rowHeights,
  };
}

/**
 * Post-processes SheetJS Community XLSX OOXML archive using fflate so every worksheet
 * emits compliant ECMA-376 styles (`readingOrder="2"`, borders, fills, fonts, valid custom `numFmtId >= 164`),
 * RTL sheet views, frozen table header panes + active selection, custom row heights, and Print Fit-To-Page.
 */
function enhanceWorkbookXmlWithRtlAndFreezePanes(
  rawBytes: Uint8Array,
  sheetsMeta: BuiltWorksheetMeta[]
): Uint8Array {
  try {
    const archive = unzipSync(rawBytes);

    // 1. Install ECMA-376 valid RTL styles.xml
    archive['xl/styles.xml'] = strToU8(EXCEL_STYLES_XML);

    // 2. Ensure xl/workbook.xml has valid <bookViews>
    if (archive['xl/workbook.xml']) {
      let wbXml = strFromU8(archive['xl/workbook.xml']);
      if (!wbXml.includes('<bookViews')) {
        wbXml = wbXml.replace(
          /<sheets>/,
          '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="14000"/></bookViews><sheets>'
        );
      }
      archive['xl/workbook.xml'] = strToU8(wbXml);
    }

    // 3. Patch every xl/worksheets/sheetN.xml in strict ECMA-376 element order
    const sheetPaths = Object.keys(archive)
      .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
      .sort((a, b) => {
        const na = Number(a.match(/sheet(\d+)\.xml/)?.[1] ?? 0);
        const nb = Number(b.match(/sheet(\d+)\.xml/)?.[1] ?? 0);
        return na - nb;
      });

    sheetPaths.forEach((sheetPath, idx) => {
      let xml = strFromU8(archive[sheetPath]);
      const meta = sheetsMeta[idx];
      const freezeRows = meta?.freezeRows ?? 1;
      const colCount = meta?.colCount ?? 6;
      const topLeftCell = `A${freezeRows + 1}`;
      const paneXml =
        freezeRows > 0
          ? `<pane ySplit="${freezeRows}" topLeftCell="${topLeftCell}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="${topLeftCell}" sqref="${topLeftCell}"/>`
          : '';

      // Replace <sheetViews> cleanly
      const nextSheetView = `<sheetViews><sheetView rightToLeft="1" workbookViewId="0">${paneXml}</sheetView></sheetViews>`;
      if (/<sheetViews>[\s\S]*?<\/sheetViews>/.test(xml)) {
        xml = xml.replace(/<sheetViews>[\s\S]*?<\/sheetViews>/, nextSheetView);
      } else if (/<worksheet[^>]*>/.test(xml)) {
        xml = xml.replace(/(<worksheet[^>]*>)/, `$1${nextSheetView}`);
      }

      // Add <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr> right after <worksheet ...>
      if (!xml.includes('<sheetPr')) {
        xml = xml.replace(
          /(<worksheet[^>]*>)/,
          '$1<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'
        );
      }

      // Apply exact cell styles (s="...") from meta.cellStyles
      if (meta?.cellStyles) {
        xml = xml.replace(/<c r="([A-Z]+\d+)"([^>]*)>/g, (full, ref: string, attrs: string) => {
          const styleId = meta.cellStyles[ref];
          if (styleId === undefined) return full;
          if (/\ss="\d+"/.test(attrs)) {
            return `<c r="${ref}"${attrs.replace(/\ss="\d+"/, ` s="${styleId}"`)}>`;
          }
          return `<c r="${ref}" s="${styleId}"${attrs}>`;
        });
      }

      // Apply explicit row heights (<row r="N" ht="H" customHeight="1">)
      if (meta?.rowHeights) {
        xml = xml.replace(/<row r="(\d+)"([^>]*)>/g, (full, rowStr: string, attrs: string) => {
          const ht = meta.rowHeights[Number(rowStr)];
          if (!ht) return full;
          const cleanedAttrs = attrs
            .replace(/\sht="[^"]*"/g, '')
            .replace(/\scustomHeight="[^"]*"/g, '');
          return `<row r="${rowStr}" ht="${ht}" customHeight="1"${cleanedAttrs}>`;
        });
      }

      // Add page margins & fit-to-page print setup before </worksheet>
      if (!xml.includes('<pageSetup')) {
        const orientation = colCount >= 7 ? 'landscape' : 'portrait';
        xml = xml.replace(
          /<\/worksheet>/,
          `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.25" footer="0.25"/><pageSetup paperSize="9" orientation="${orientation}" fitToWidth="1" fitToHeight="0"/></worksheet>`
        );
      }

      archive[sheetPath] = strToU8(xml);
    });

    return zipSync(archive);
  } catch {
    return rawBytes;
  }
}

export function buildReportWorkbook(options: {
  sheetName: string;
  title: string;
  metaLines: string[];
  summaryRows: ExcelSummaryRow[];
  headers: string[];
  rows: (string | number)[][];
  totalsRow?: (string | number)[];
  columnTypes?: ExcelColumnType[];
  extraSheets?: ReportExcelSheet[];
}): { wb: XLSX.WorkBook; freezeRowsPerSheet: number[]; sheetsMeta: BuiltWorksheetMeta[] } {
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };

  const usedNames = new Set<string>();
  const freezeRowsPerSheet: number[] = [];
  const sheetsMeta: BuiltWorksheetMeta[] = [];

  const registerSheet = (spec: ReportExcelSheet) => {
    const baseName =
      spec.sheetName.replace(/[\\/?*[\]:]/g, '').trim().slice(0, 28) || 'التقرير';
    let candidate = baseName;
    let counter = 2;
    while (usedNames.has(candidate)) {
      candidate = `${baseName.slice(0, 25)} (${counter})`;
      counter++;
    }
    usedNames.add(candidate);
    const built = buildWorksheetFromSheetSpec(spec);
    freezeRowsPerSheet.push(built.freezeRows);
    sheetsMeta.push(built);
    XLSX.utils.book_append_sheet(wb, built.ws, candidate);
  };

  registerSheet({
    sheetName: options.sheetName,
    title: options.title,
    metaLines: options.metaLines,
    summaryRows: options.summaryRows,
    headers: options.headers,
    rows: options.rows,
    totalsRow: options.totalsRow,
    columnTypes: options.columnTypes,
  });

  if (options.extraSheets) {
    options.extraSheets.forEach(registerSheet);
  }

  return { wb, freezeRowsPerSheet, sheetsMeta };
}

export function buildReportWorkbookBytes(options: {
  sheetName: string;
  title: string;
  metaLines: string[];
  summaryRows: ExcelSummaryRow[];
  headers: string[];
  rows: (string | number)[][];
  totalsRow?: (string | number)[];
  columnTypes?: ExcelColumnType[];
  extraSheets?: ReportExcelSheet[];
}): Uint8Array {
  const { wb, sheetsMeta } = buildReportWorkbook(options);
  const rawBuffer = XLSX.write(wb, {
    bookType: 'xlsx',
    type: 'array',
    bookSST: true,
    cellDates: false,
  }) as ArrayBuffer;
  return enhanceWorkbookXmlWithRtlAndFreezePanes(
    new Uint8Array(rawBuffer),
    sheetsMeta
  );
}

// ==================== PLATFORM SAVE & SHARE (WEB / CAPACITOR / MOBILE) ====================

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function isCapacitorNativeRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
    .Capacitor;
  return Boolean(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function saveExportedFileToDevice(
  file: GeneratedExportFile
): Promise<{ method: 'web' | 'capacitor' }> {
  if (typeof window !== 'undefined' && isCapacitorNativeRuntime()) {
    const capPlugins = (
      window as unknown as {
        Capacitor?: {
          Plugins?: {
            Filesystem?: {
              writeFile: (opts: {
                path: string;
                data: string;
                directory: string;
                recursive?: boolean;
              }) => Promise<{ uri: string }>;
            };
          };
        };
      }
    ).Capacitor?.Plugins;

    if (capPlugins?.Filesystem?.writeFile) {
      const base64Data = uint8ArrayToBase64(file.bytes);
      await capPlugins.Filesystem.writeFile({
        path: file.filename,
        data: base64Data,
        directory: 'DOCUMENTS',
        recursive: true,
      });
      return { method: 'capacitor' };
    }
  }

  triggerBlobDownload(file.blob, file.filename);
  return { method: 'web' };
}

export async function shareExportedFile(
  file: GeneratedExportFile,
  title: string,
  text: string
): Promise<string | null> {
  // 1. Capacitor Native Share Plugin (Android / iOS native shell)
  if (typeof window !== 'undefined' && isCapacitorNativeRuntime()) {
    const capPlugins = (
      window as unknown as {
        Capacitor?: {
          Plugins?: {
            Filesystem?: {
              writeFile: (opts: {
                path: string;
                data: string;
                directory: string;
                recursive?: boolean;
              }) => Promise<{ uri: string }>;
            };
            Share?: {
              share: (opts: {
                title: string;
                text?: string;
                url: string;
                dialogTitle?: string;
              }) => Promise<void>;
            };
          };
        };
      }
    ).Capacitor?.Plugins;

    if (capPlugins?.Filesystem?.writeFile && capPlugins?.Share?.share) {
      try {
        const base64Data = uint8ArrayToBase64(file.bytes);
        const written = await capPlugins.Filesystem.writeFile({
          path: file.filename,
          data: base64Data,
          directory: 'CACHE',
          recursive: true,
        });
        await capPlugins.Share.share({
          title,
          text,
          url: written.uri,
          dialogTitle: title,
        });
        return null;
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return null;
      }
    }
  }

  // 2. Web Share API Level 2 (iOS Safari, Android Chrome, Mobile WebViews)
  try {
    const fileObj = new File([file.blob], file.filename, {
      type: file.mimeType,
    });
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [fileObj] })
    ) {
      await navigator.share({
        title,
        text,
        files: [fileObj],
      });
      return null;
    }
    return 'المشاركة المباشرة للملفات غير مدعومة في هذا المتصفح، يمكنك استخدام زر «حفظ / تنزيل الملف» ومشاركته من جهازك.';
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return null;
    return 'تعذرت المشاركة المباشرة، يمكنك حفظ الملف ومشاركته يدوياً.';
  }
}

export function downloadReportExcel(options: {
  filename: string;
  sheetName: string;
  title: string;
  metaLines: string[];
  summaryRows: ExcelSummaryRow[];
  headers: string[];
  rows: (string | number)[][];
  totalsRow?: (string | number)[];
  columnTypes?: ExcelColumnType[];
  extraSheets?: ReportExcelSheet[];
  autoDownload?: boolean;
}): GeneratedExportFile {
  const bytes = buildReportWorkbookBytes(options);
  const mimeType =
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const copyBuffer = new Uint8Array(bytes).buffer;
  const blob = new Blob([copyBuffer], { type: mimeType });
  const finalFilename = options.filename.endsWith('.xlsx')
    ? options.filename
    : `${options.filename}.xlsx`;

  if (options.autoDownload !== false) {
    triggerBlobDownload(blob, finalFilename);
  }

  return {
    blob,
    bytes,
    filename: finalFilename,
    mimeType,
  };
}

// ==================== SEARCHABLE VECTOR ARABIC PDF ENGINE ====================

let cachedArabicFontsPromise: Promise<{
  regularBase64: string;
  boldBase64: string;
}> | null = null;

async function arrayBufferToBase64(buffer: ArrayBuffer): Promise<string> {
  return uint8ArrayToBase64(new Uint8Array(buffer));
}

async function loadArabicPdfFonts(): Promise<{
  regularBase64: string;
  boldBase64: string;
}> {
  if (!cachedArabicFontsPromise) {
    cachedArabicFontsPromise = (async () => {
      if (typeof window !== 'undefined' && typeof fetch === 'function') {
        const [regRes, boldRes] = await Promise.all([
          fetch('/fonts/DejaVuSans.ttf'),
          fetch('/fonts/DejaVuSans-Bold.ttf'),
        ]);
        if (!regRes.ok || !boldRes.ok) {
          throw new Error('تعذر تحميل الخط العربي لتوليد ملف PDF');
        }
        const [regBuf, boldBuf] = await Promise.all([
          regRes.arrayBuffer(),
          boldRes.arrayBuffer(),
        ]);
        return {
          regularBase64: await arrayBufferToBase64(regBuf),
          boldBase64: await arrayBufferToBase64(boldBuf),
        };
      }
      throw new Error('الخط العربي غير متاح في هذه البيئة');
    })();
  }
  return cachedArabicFontsPromise;
}

/**
 * Creates a jsPDF instance whose text pipeline emits pre-shaped visual RTL Unicode
 * verbatim through the Identity-H UTF-16 encoder, bypassing jsPDF's built-in
 * `processArabic` and `__bidiEngine__` listeners (which would otherwise double-reverse
 * text already shaped by `shapeArabicForPdf`).
 */
function createVerbatimUnicodePdf(options: jsPDFOptions): jsPDF {
  const api = (
    jsPDF as unknown as {
      API?: { events?: Array<[string, (...args: unknown[]) => unknown]> };
    }
  ).API;

  if (!api || !Array.isArray(api.events)) {
    return new jsPDF(options);
  }

  const originalEvents = [...api.events];
  api.events = originalEvents.filter(([eventName, listener]) => {
    if (eventName === 'preProcessText') {
      return false;
    }
    if (eventName === 'postProcessText' && typeof listener === 'function') {
      const src = listener.toString();
      if (
        src.includes('doBidiReorder') ||
        src.includes('isInputVisual') ||
        src.includes('__bidiEngine__')
      ) {
        return false;
      }
    }
    return true;
  });

  try {
    return new jsPDF(options);
  } finally {
    api.events = originalEvents;
  }
}

/**
 * Draws the official project LogoMark emblem (rounded #123B70 -> #2878C8 gradient square
 * with white shield & branch/crossbar SVG paths matching SharedUI.tsx LogoMark).
 */
function drawProjectLogoMark(
  pdf: jsPDF,
  x: number,
  y: number,
  boxSize: number
): void {
  const radius = boxSize * 0.24;

  // Base rounded square (#123B70)
  pdf.setFillColor(18, 59, 112);
  pdf.roundedRect(x, y, boxSize, boxSize, radius, radius, 'F');

  // Clipped diagonal gradient overlay (#123B70 -> #2878C8)
  pdf.saveGraphicsState();
  pdf.roundedRect(x, y, boxSize, boxSize, radius, radius, null);
  pdf.clip();

  const steps = 18;
  const bandHeight = boxSize / steps + 0.08;
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    const r = Math.round(18 + (40 - 18) * t);
    const g = Math.round(59 + (120 - 59) * t);
    const b = Math.round(112 + (200 - 112) * t);
    pdf.setFillColor(r, g, b);
    pdf.rect(x, y + i * (boxSize / steps), boxSize, bandHeight, 'F');
  }
  pdf.restoreGraphicsState();

  // Official LogoMark SVG paths (viewBox="0 0 32 32", scaled to 58% inside box)
  const svgSize = boxSize * 0.58;
  const ox = x + (boxSize - svgSize) / 2;
  const oy = y + (boxSize - svgSize) / 2;
  const s = svgSize / 32;
  const px = (vx: number) => ox + vx * s;
  const py = (vy: number) => oy + vy * s;

  pdf.setDrawColor(255, 255, 255);
  pdf.setLineJoin('round');
  pdf.setLineCap('butt');
  pdf.setLineWidth(2.1 * s);

  // Shield: M16 3 L27 7.5 V15.5 C27 22.3 22.3 27.6 16 29.5 C9.7 27.6 5 22.3 5 15.5 V7.5 L16 3 Z
  pdf.moveTo(px(16), py(3));
  pdf.lineTo(px(27), py(7.5));
  pdf.lineTo(px(27), py(15.5));
  pdf.curveTo(px(27), py(22.3), px(22.3), py(27.6), px(16), py(29.5));
  pdf.curveTo(px(9.7), py(27.6), px(5), py(22.3), px(5), py(15.5));
  pdf.lineTo(px(5), py(7.5));
  pdf.lineTo(px(16), py(3));
  pdf.close();
  pdf.stroke();

  // Inner emblem strokes: strokeWidth=1.9, lineCap="round", lineJoin="round"
  pdf.setLineCap('round');
  pdf.setLineJoin('round');
  pdf.setLineWidth(1.9 * s);

  // Vertical stem: M16 9 V22
  pdf.moveTo(px(16), py(9));
  pdf.lineTo(px(16), py(22));
  pdf.stroke();

  // Left curve: M16 9 C13.5 11.2 11.5 11.8 10 12
  pdf.moveTo(px(16), py(9));
  pdf.curveTo(px(13.5), py(11.2), px(11.5), py(11.8), px(10), py(12));
  pdf.stroke();

  // Right curve: M16 9 C18.5 11.2 20.5 11.8 22 12
  pdf.moveTo(px(16), py(9));
  pdf.curveTo(px(18.5), py(11.2), px(20.5), py(11.8), px(22), py(12));
  pdf.stroke();

  // Horizontal bar: M11.5 16.5 H20.5
  pdf.moveTo(px(11.5), py(16.5));
  pdf.lineTo(px(20.5), py(16.5));
  pdf.stroke();
}

function formatPdfCellText(val: string | number): string {
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '0';
    const hasFraction = Math.abs(val - Math.trunc(val)) > 1e-6;
    return val.toLocaleString('en-US', {
      minimumFractionDigits: hasFraction ? 2 : 0,
      maximumFractionDigits: 2,
    });
  }
  const str = String(val ?? '').trim();
  return str || '—';
}

export function buildVectorArabicReportPdfBytes(
  options: VectorPdfExportOptions & {
    fonts: { regularBase64: string; boldBase64: string };
  }
): { bytes: Uint8Array; pageCount: number; orientation: 'portrait' | 'landscape' } {
  const orientation: 'portrait' | 'landscape' =
    options.orientation === 'portrait' || options.orientation === 'landscape'
      ? options.orientation
      : options.headers.length >= 7
        ? 'landscape'
        : 'portrait';

  const pageSize = options.pageSize || 'a4';
  const pdf = createVerbatimUnicodePdf({
    orientation,
    unit: 'mm',
    format: pageSize,
    compress: true,
  });

  pdf.addFileToVFS('DejaVuSans.ttf', options.fonts.regularBase64);
  pdf.addFont('DejaVuSans.ttf', 'DejaVuSans', 'normal');
  pdf.addFileToVFS('DejaVuSans-Bold.ttf', options.fonts.boldBase64);
  pdf.addFont('DejaVuSans-Bold.ttf', 'DejaVuSans', 'bold');
  pdf.setFont('DejaVuSans', 'normal');

  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const marginX = 12;
  const headerBottomY = 25.5;
  const footerTopY = pageHeight - 13;
  const contentWidth = pageWidth - marginX * 2;
  const rightEdgeX = pageWidth - marginX;
  const dateLabel = options.dateLabel || new Date().toLocaleDateString('ar-SA');
  const currency = options.currency || 'ر.س';

  const drawPageChrome = (isContinuation: boolean) => {
    // Top Executive Brand Header Banner
    pdf.setFillColor(234, 243, 252); // #EAF3FC
    pdf.rect(0, 0, pageWidth, 23.2, 'F');
    pdf.setFillColor(18, 59, 112); // #123B70
    pdf.rect(0, 22.4, pageWidth, 0.9, 'F');

    // Official Project LogoMark on top-right
    const logoSize = 14;
    const logoX = rightEdgeX - logoSize;
    const logoY = 4.2;
    drawProjectLogoMark(pdf, logoX, logoY, logoSize);

    // Title (Right-aligned beside LogoMark)
    const textRightX = logoX - 3.8;
    pdf.setFont('DejaVuSans', 'bold');
    pdf.setFontSize(12);
    pdf.setTextColor(18, 59, 112);
    pdf.text(shapeArabicForPdf(options.title), textRightX, 10.2, {
      align: 'right',
    });

    // Subtitle
    pdf.setFont('DejaVuSans', 'normal');
    pdf.setFontSize(9.2);
    pdf.setTextColor(40, 120, 200);
    const subText = isContinuation
      ? `${options.subtitle} (تابع)`
      : options.subtitle;
    pdf.text(shapeArabicForPdf(subText), textRightX, 17.2, {
      align: 'right',
    });

    // Issue Date pill block (Left-aligned)
    pdf.setFont('DejaVuSans', 'normal');
    pdf.setFontSize(7.4);
    pdf.setTextColor(100, 116, 139);
    pdf.text(shapeArabicForPdf('تاريخ الإصدار'), marginX, 9.6, { align: 'left' });
    pdf.setFont('DejaVuSans', 'bold');
    pdf.setFontSize(8.5);
    pdf.setTextColor(23, 43, 69);
    pdf.text(shapeArabicForPdf(dateLabel), marginX, 15.6, { align: 'left' });
  };

  drawPageChrome(false);
  let cursorY = headerBottomY + 2;

  // Metadata Card with right brand accent bar
  if (options.metaLines.length > 0) {
    pdf.setFont('DejaVuSans', 'normal');
    pdf.setFontSize(8.0);
    const wrappedMeta = options.metaLines.flatMap((line) =>
      wrapArabicTextLines(line, contentWidth - 10, (v) => pdf.getTextWidth(v))
    );
    const lineStep = 4.5;
    const boxH = wrappedMeta.length * lineStep + 4.4;
    pdf.setFillColor(248, 250, 252);
    pdf.setDrawColor(203, 213, 225);
    pdf.setLineWidth(0.25);
    pdf.roundedRect(marginX, cursorY, contentWidth, boxH, 1.5, 1.5, 'FD');

    // Right accent bar
    pdf.setFillColor(40, 120, 200);
    pdf.rect(rightEdgeX - 1.2, cursorY + 1.2, 1.2, boxH - 2.4, 'F');

    pdf.setTextColor(51, 65, 85);
    let my = cursorY + 4.7;
    for (const mLine of wrappedMeta) {
      pdf.text(mLine, rightEdgeX - 4.2, my, { align: 'right' });
      my += lineStep;
    }
    cursorY += boxH + 4;
  }

  // KPI Summary Cards with top brand accent bar
  if (options.summaryRows.length > 0) {
    const kpis = options.summaryRows.slice(0, 6);
    const colsPerRow = Math.min(kpis.length, 4);
    const gap = 3;
    const cardW = (contentWidth - gap * (colsPerRow - 1)) / colsPerRow;
    const cardH = 16.2;

    for (let i = 0; i < kpis.length; i += colsPerRow) {
      const chunk = kpis.slice(i, i + colsPerRow);
      if (cursorY + cardH > footerTopY - 6) {
        pdf.addPage();
        drawPageChrome(true);
        cursorY = headerBottomY + 2;
      }
      chunk.forEach((kpi, idx) => {
        const x = rightEdgeX - (idx + 1) * cardW - idx * gap;
        pdf.setFillColor(255, 255, 255);
        pdf.setDrawColor(203, 213, 225);
        pdf.setLineWidth(0.25);
        pdf.roundedRect(x, cursorY, cardW, cardH, 1.5, 1.5, 'FD');

        // Top brand stripe (primary navy on first card, brand blue on subsequent)
        if (i === 0 && idx === 0) {
          pdf.setFillColor(18, 59, 112);
        } else {
          pdf.setFillColor(40, 120, 200);
        }
        pdf.rect(x + 0.3, cursorY + 0.2, cardW - 0.6, 1.1, 'F');

        pdf.setFont('DejaVuSans', 'normal');
        pdf.setFontSize(7.3);
        pdf.setTextColor(90, 104, 122);
        const cleanKpiLabel = kpi.label.replace(` (${currency})`, '').trim();
        const labelLines = wrapArabicTextLines(cleanKpiLabel, cardW - 4.5, (v) =>
          pdf.getTextWidth(v)
        );
        pdf.text(labelLines[0] ?? '', x + cardW - 2.6, cursorY + 6.2, {
          align: 'right',
        });

        const isNeg =
          (typeof kpi.value === 'number' && kpi.value < 0) ||
          (typeof kpi.value === 'string' && /^\s*-\d/.test(kpi.value));
        pdf.setFont('DejaVuSans', 'bold');
        pdf.setFontSize(9.4);
        if (isNeg) {
          pdf.setTextColor(184, 56, 56);
        } else {
          pdf.setTextColor(18, 59, 112);
        }
        const valText =
          typeof kpi.value === 'number' && !kpi.label.includes('عدد')
            ? `${formatPdfCellText(kpi.value)} ${currency}`
            : String(kpi.value);
        pdf.text(shapeArabicForPdf(valText), x + cardW - 2.6, cursorY + 12.6, {
          align: 'right',
        });
      });
      cursorY += cardH + 3.5;
    }
  }

  // Helper to render any table with automatic RTL columns, gridlines, row-safe pagination, and repeated headers
  const renderTableSection = (table: {
    sectionTitle?: string;
    headers: string[];
    rows: (string | number)[][];
    totalsRow?: (string | number)[];
    headerRgb?: [number, number, number];
  }) => {
    const colCount = Math.max(1, table.headers.length);
    const headerRgb = table.headerRgb ?? [18, 59, 112];

    if (table.sectionTitle) {
      if (cursorY + 18 > footerTopY) {
        pdf.addPage();
        drawPageChrome(true);
        cursorY = headerBottomY + 2;
      }
      pdf.setFont('DejaVuSans', 'bold');
      pdf.setFontSize(10.2);
      pdf.setTextColor(18, 59, 112);
      pdf.text(shapeArabicForPdf(table.sectionTitle), rightEdgeX, cursorY + 4.4, {
        align: 'right',
      });
      cursorY += 7.5;
    }

    const tableFontSize = colCount >= 13 ? 6.0 : colCount >= 9 ? 6.6 : 7.3;
    const headerFontSize = colCount >= 13 ? 6.2 : colCount >= 9 ? 6.9 : 7.6;
    const lineStep = colCount >= 13 ? 3.5 : 4.0;
    const padX = colCount >= 13 ? 1.2 : 1.7;

    // Proportional column widths measured accurately with DejaVuSans & bounded inside contentWidth
    pdf.setFont('DejaVuSans', 'normal');
    pdf.setFontSize(tableFontSize);
    const rawWeights = table.headers.map((h, colIdx) => {
      const headerW = pdf.getTextWidth(shapeArabicForPdf(String(h ?? '')));
      const maxRowW = table.rows
        .slice(0, 40)
        .reduce(
          (m, r) =>
            Math.max(
              m,
              pdf.getTextWidth(shapeArabicForPdf(formatPdfCellText(r[colIdx] ?? '')))
            ),
          0
        );
      const totalVal = table.totalsRow?.[colIdx];
      const totalW =
        totalVal !== undefined && totalVal !== ''
          ? pdf.getTextWidth(shapeArabicForPdf(formatPdfCellText(totalVal)))
          : 0;
      return Math.min(64, Math.max(11, Math.max(headerW, maxRowW, totalW) + padX * 2 + 1.5));
    });
    const weightSum = rawWeights.reduce((a, b) => a + b, 0) || 1;
    const colWidths = rawWeights.map((w) => (w / weightSum) * contentWidth);

    // Column X coordinates laid out RTL (col 0 is rightmost!)
    const colRightXs: number[] = [];
    let rx = rightEdgeX;
    for (let c = 0; c < colCount; c++) {
      colRightXs.push(rx);
      rx -= colWidths[c];
    }

    const drawVerticalDividers = (yTop: number, rowH: number, rgb: [number, number, number]) => {
      pdf.setDrawColor(rgb[0], rgb[1], rgb[2]);
      pdf.setLineWidth(0.18);
      for (let c = 0; c < colCount - 1; c++) {
        const vx = colRightXs[c] - colWidths[c];
        pdf.line(vx, yTop, vx, yTop + rowH);
      }
    };

    const drawHeaderRow = () => {
      pdf.setFont('DejaVuSans', 'bold');
      pdf.setFontSize(headerFontSize);
      const wrappedHeaders = table.headers.map((h, idx) =>
        wrapArabicTextLines(String(h), Math.max(5, colWidths[idx] - padX * 2), (v) =>
          pdf.getTextWidth(v)
        )
      );
      const maxLines = Math.max(1, ...wrappedHeaders.map((w) => w.length));
      const rowH = maxLines * (lineStep + 0.2) + 4.4;

      if (cursorY + rowH > footerTopY) {
        pdf.addPage();
        drawPageChrome(true);
        cursorY = headerBottomY + 2;
      }

      pdf.setFillColor(headerRgb[0], headerRgb[1], headerRgb[2]);
      pdf.rect(marginX, cursorY, contentWidth, rowH, 'F');
      drawVerticalDividers(cursorY, rowH, [43, 88, 148]);
      pdf.setTextColor(255, 255, 255);

      for (let c = 0; c < colCount; c++) {
        const lines = wrappedHeaders[c] ?? [];
        lines.forEach((line, lIdx) => {
          pdf.text(
            line,
            colRightXs[c] - padX,
            cursorY + 4.6 + lIdx * (lineStep + 0.2),
            { align: 'right' }
          );
        });
      }
      cursorY += rowH;
    };

    drawHeaderRow();

    if (table.rows.length === 0) {
      const emptyH = 11;
      if (cursorY + emptyH > footerTopY) {
        pdf.addPage();
        drawPageChrome(true);
        cursorY = headerBottomY + 2;
        drawHeaderRow();
      }
      pdf.setFillColor(248, 250, 252);
      pdf.setDrawColor(203, 213, 225);
      pdf.setLineWidth(0.2);
      pdf.rect(marginX, cursorY, contentWidth, emptyH, 'FD');
      pdf.setFont('DejaVuSans', 'normal');
      pdf.setFontSize(8.4);
      pdf.setTextColor(100, 116, 139);
      pdf.text(
        shapeArabicForPdf('لا توجد سجلات مطابقة لمعايير التصفية المختارة.'),
        pageWidth / 2,
        cursorY + 6.8,
        { align: 'center' }
      );
      cursorY += emptyH + 5;
      return;
    }

    for (let rIdx = 0; rIdx < table.rows.length; rIdx++) {
      const row = table.rows[rIdx];
      pdf.setFont('DejaVuSans', 'normal');
      pdf.setFontSize(tableFontSize);
      const formattedCells = Array.from({ length: colCount }, (_, c) =>
        formatPdfCellText(row[c] ?? '')
      );
      const cellLines = formattedCells.map((txt, c) =>
        wrapArabicTextLines(
          txt,
          Math.max(5, colWidths[c] - padX * 2),
          (v) => pdf.getTextWidth(v)
        )
      );
      const maxLines = Math.max(1, ...cellLines.map((l) => l.length));
      const rowH = maxLines * lineStep + 4.0;

      // Never split a row across page boundaries; repeat table header cleanly on new page
      if (cursorY + rowH > footerTopY) {
        pdf.addPage();
        drawPageChrome(true);
        cursorY = headerBottomY + 2;
        drawHeaderRow();
        pdf.setFont('DejaVuSans', 'normal');
        pdf.setFontSize(tableFontSize);
      }

      if (rIdx % 2 === 1) {
        pdf.setFillColor(248, 250, 252);
        pdf.rect(marginX, cursorY, contentWidth, rowH, 'F');
      } else {
        pdf.setFillColor(255, 255, 255);
        pdf.rect(marginX, cursorY, contentWidth, rowH, 'F');
      }

      drawVerticalDividers(cursorY, rowH, [226, 232, 240]);
      pdf.setDrawColor(203, 213, 225);
      pdf.setLineWidth(0.2);
      pdf.rect(marginX, cursorY, contentWidth, rowH, 'S');

      for (let c = 0; c < colCount; c++) {
        const rawVal = row[c];
        const formatted = formattedCells[c];
        const isNeg =
          (typeof rawVal === 'number' && rawVal < 0) ||
          /^\s*-\d/.test(formatted);
        if (formatted === '—') {
          pdf.setTextColor(148, 163, 184);
        } else if (isNeg) {
          pdf.setTextColor(184, 56, 56);
        } else {
          pdf.setTextColor(23, 43, 69);
        }
        cellLines[c].forEach((line, lIdx) => {
          pdf.text(
            line,
            colRightXs[c] - padX,
            cursorY + 4.4 + lIdx * lineStep,
            { align: 'right' }
          );
        });
      }
      cursorY += rowH;
    }

    if (table.totalsRow && table.totalsRow.length > 0) {
      pdf.setFont('DejaVuSans', 'bold');
      pdf.setFontSize(headerFontSize);
      const totalLines = Array.from({ length: colCount }, (_, c) =>
        wrapArabicTextLines(
          table.totalsRow?.[c] !== '' && table.totalsRow?.[c] !== undefined
            ? formatPdfCellText(table.totalsRow[c])
            : '',
          Math.max(5, colWidths[c] - padX * 2),
          (v) => pdf.getTextWidth(v)
        )
      );
      const maxLines = Math.max(1, ...totalLines.map((l) => l.length));
      const rowH = maxLines * (lineStep + 0.2) + 4.4;

      if (cursorY + rowH > footerTopY) {
        pdf.addPage();
        drawPageChrome(true);
        cursorY = headerBottomY + 2;
        drawHeaderRow();
        pdf.setFont('DejaVuSans', 'bold');
        pdf.setFontSize(headerFontSize);
      }

      pdf.setFillColor(234, 243, 252);
      pdf.rect(marginX, cursorY, contentWidth, rowH, 'F');
      drawVerticalDividers(cursorY, rowH, [191, 219, 254]);
      pdf.setDrawColor(18, 59, 112);
      pdf.setLineWidth(0.45);
      pdf.line(marginX, cursorY, rightEdgeX, cursorY);
      pdf.line(marginX, cursorY + rowH, rightEdgeX, cursorY + rowH);
      pdf.setTextColor(18, 59, 112);

      for (let c = 0; c < colCount; c++) {
        totalLines[c].forEach((line, lIdx) => {
          if (!line) return;
          pdf.text(
            line,
            colRightXs[c] - padX,
            cursorY + 4.5 + lIdx * (lineStep + 0.2),
            { align: 'right' }
          );
        });
      }
      cursorY += rowH;
    }

    cursorY += 5.5;
  };

  renderTableSection({
    headers: options.headers,
    rows: options.rows,
    totalsRow: options.totalsRow,
    headerRgb: [18, 59, 112],
  });

  if (options.extraSheets) {
    for (const sheet of options.extraSheets) {
      renderTableSection({
        sectionTitle: sheet.sheetName,
        headers: sheet.headers,
        rows: sheet.rows,
        totalsRow: sheet.totalsRow,
        headerRgb: [40, 120, 200],
      });
    }
  }

  // Signature Footer
  if (cursorY + 11 > footerTopY) {
    pdf.addPage();
    drawPageChrome(true);
    cursorY = headerBottomY + 4;
  }
  pdf.setDrawColor(203, 213, 225);
  pdf.setLineWidth(0.25);
  pdf.line(marginX, cursorY, rightEdgeX, cursorY);
  pdf.setFont('DejaVuSans', 'normal');
  pdf.setFontSize(8.0);
  pdf.setTextColor(90, 104, 122);
  pdf.text(
    shapeArabicForPdf(`وثيقة صادرة إلكترونياً من نظام ${options.title}`),
    rightEdgeX,
    cursorY + 5.2,
    { align: 'right' }
  );
  if (options.issuerName) {
    pdf.setFont('DejaVuSans', 'bold');
    pdf.setTextColor(23, 43, 69);
    pdf.text(
      shapeArabicForPdf(`المُصدر: ${options.issuerName}`),
      marginX,
      cursorY + 5.2,
      { align: 'left' }
    );
  }

  // Stamp exact page numbers ("صفحة X من Y") across all pages
  const totalPages = pdf.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    pdf.setPage(p);
    pdf.setDrawColor(203, 213, 225);
    pdf.setLineWidth(0.25);
    pdf.line(marginX, pageHeight - 10, rightEdgeX, pageHeight - 10);
    pdf.setFont('DejaVuSans', 'normal');
    pdf.setFontSize(8.0);
    pdf.setTextColor(74, 85, 104);
    pdf.text(
      shapeArabicForPdf('صندوق الإشراف – ذوي محسن'),
      rightEdgeX,
      pageHeight - 5.2,
      { align: 'right' }
    );
    pdf.text(
      shapeArabicForPdf(`صفحة ${p} من ${totalPages}`),
      marginX,
      pageHeight - 5.2,
      { align: 'left' }
    );
  }

  const ab = pdf.output('arraybuffer') as ArrayBuffer;
  return {
    bytes: new Uint8Array(ab),
    pageCount: totalPages,
    orientation,
  };
}

export async function downloadVectorArabicReportPdf(
  options: VectorPdfExportOptions & { autoDownload?: boolean }
): Promise<GeneratedExportFile> {
  const fonts = options.fonts ?? (await loadArabicPdfFonts());
  const built = buildVectorArabicReportPdfBytes({ ...options, fonts });
  const finalFilename = options.filename.endsWith('.pdf')
    ? options.filename
    : `${options.filename}.pdf`;
  const mimeType = 'application/pdf';
  const blob = new Blob([new Uint8Array(built.bytes).buffer], { type: mimeType });
  if (options.autoDownload !== false) {
    triggerBlobDownload(blob, finalFilename);
  }
  return {
    blob,
    bytes: built.bytes,
    filename: finalFilename,
    mimeType,
    pageCount: built.pageCount,
  };
}

/** Renders crisp RTL Arabic header/footer text as PNG using browser Canvas font shaping */
function renderArabicBannerCanvas(
  widthPx: number,
  heightPx: number,
  draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void
): string {
  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  draw(ctx, widthPx, heightPx);
  return canvas.toDataURL('image/png');
}

/**
 * High-fidelity browser PDF exporter:
 * 1. If `[data-pdf-page]` paginated sections exist and row count is moderate, renders each page independently
 *    with repeated table headers and zero mid-row splits.
 * 2. If `vectorOptions` is provided and either rows exceed DOM-capture safety threshold (>160 rows)
 *    or DOM capture fails on mobile WebViews, transparently generates a searchable vector Arabic PDF
 *    with embedded DejaVuSans TTF fonts.
 */
export async function downloadReportPdfFromElement(
  element: HTMLElement,
  filename: string,
  options?: {
    title?: string;
    subtitle?: string;
    dateLabel?: string;
    pageSize?: 'a4' | 'a3' | 'letter';
    orientation?: 'portrait' | 'landscape';
    margins?: { top: number; bottom: number; left: number; right: number };
    vectorFallbackOptions?: Omit<VectorPdfExportOptions, 'filename'>;
  }
): Promise<GeneratedExportFile> {
  const title = options?.title || 'صندوق الإشراف – ذوي محسن';
  const subtitle = options?.subtitle || '';
  const dateLabel = options?.dateLabel || new Date().toLocaleDateString('ar-SA');
  const pageSize = options?.pageSize || 'a4';
  const orientation = options?.orientation || 'portrait';
  const margins = options?.margins || { top: 20, bottom: 16, left: 12, right: 12 };

  // Large dataset optimization: use crisp searchable Vector PDF directly to prevent mobile WebView Canvas OOM
  if (
    options?.vectorFallbackOptions &&
    options.vectorFallbackOptions.rows.length > 160
  ) {
    return downloadVectorArabicReportPdf({
      ...options.vectorFallbackOptions,
      filename,
      orientation,
      pageSize,
    });
  }

  const originalDir = element.dir;
  const originalStyle = element.style.cssText;
  element.dir = 'rtl';
  element.style.cssText = `${originalStyle}; direction: rtl;`;

  try {
    const pdf = new jsPDF({
      orientation,
      unit: 'mm',
      format: pageSize,
    });

    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const contentWidth = pageWidth - margins.left - margins.right;
    const availableHeightMm = pageHeight - margins.top - margins.bottom;
    const headerHeightMm = 14;
    const footerHeightMm = 10;

    const addArabicHeaderFooter = (pageNum: number, pagesTotal: number) => {
      const headerImg = renderArabicBannerCanvas(1400, 96, (ctx, w, h) => {
        ctx.fillStyle = '#EAF3FC';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#123B70';
        ctx.fillRect(0, h - 4, w, 4);

        // Draw official LogoMark on the right side of the header banner
        const box = 62;
        const bx = w - 36 - box;
        const by = (h - 4 - box) / 2;
        const rad = 14;
        const grad = ctx.createLinearGradient(bx, by, bx + box, by + box);
        grad.addColorStop(0, '#123B70');
        grad.addColorStop(1, '#2878C8');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect(bx, by, box, box, rad);
        ctx.fill();

        const svgSize = box * 0.58;
        const ox = bx + (box - svgSize) / 2;
        const oy = by + (box - svgSize) / 2;
        const sc = svgSize / 32;
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineJoin = 'round';
        ctx.lineCap = 'butt';
        ctx.lineWidth = 2.1 * sc;
        ctx.beginPath();
        ctx.moveTo(ox + 16 * sc, oy + 3 * sc);
        ctx.lineTo(ox + 27 * sc, oy + 7.5 * sc);
        ctx.lineTo(ox + 27 * sc, oy + 15.5 * sc);
        ctx.bezierCurveTo(
          ox + 27 * sc,
          oy + 22.3 * sc,
          ox + 22.3 * sc,
          oy + 27.6 * sc,
          ox + 16 * sc,
          oy + 29.5 * sc
        );
        ctx.bezierCurveTo(
          ox + 9.7 * sc,
          oy + 27.6 * sc,
          ox + 5 * sc,
          oy + 22.3 * sc,
          ox + 5 * sc,
          oy + 15.5 * sc
        );
        ctx.lineTo(ox + 5 * sc, oy + 7.5 * sc);
        ctx.closePath();
        ctx.stroke();

        ctx.lineCap = 'round';
        ctx.lineWidth = 1.9 * sc;
        ctx.beginPath();
        ctx.moveTo(ox + 16 * sc, oy + 9 * sc);
        ctx.lineTo(ox + 16 * sc, oy + 22 * sc);
        ctx.moveTo(ox + 16 * sc, oy + 9 * sc);
        ctx.bezierCurveTo(
          ox + 13.5 * sc,
          oy + 11.2 * sc,
          ox + 11.5 * sc,
          oy + 11.8 * sc,
          ox + 10 * sc,
          oy + 12 * sc
        );
        ctx.moveTo(ox + 16 * sc, oy + 9 * sc);
        ctx.bezierCurveTo(
          ox + 18.5 * sc,
          oy + 11.2 * sc,
          ox + 20.5 * sc,
          oy + 11.8 * sc,
          ox + 22 * sc,
          oy + 12 * sc
        );
        ctx.moveTo(ox + 11.5 * sc, oy + 16.5 * sc);
        ctx.lineTo(ox + 20.5 * sc, oy + 16.5 * sc);
        ctx.stroke();

        ctx.direction = 'rtl';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#123B70';
        ctx.font = '700 28px "Cairo", "IBM Plex Sans Arabic", sans-serif';
        ctx.fillText(title, bx - 18, subtitle ? h * 0.38 : h * 0.5);

        if (subtitle) {
          ctx.fillStyle = '#2878C8';
          ctx.font = '600 21px "IBM Plex Sans Arabic", "Cairo", sans-serif';
          ctx.fillText(subtitle, bx - 18, h * 0.72);
        }

        ctx.textAlign = 'left';
        ctx.fillStyle = '#4A5568';
        ctx.font = '500 21px "IBM Plex Sans Arabic", "Cairo", sans-serif';
        ctx.fillText(dateLabel, 36, h * 0.52);
      });

      if (headerImg) {
        pdf.addImage(headerImg, 'PNG', 0, 0, pageWidth, headerHeightMm, undefined, 'FAST');
      }

      const footerImg = renderArabicBannerCanvas(1400, 64, (ctx, w, h) => {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#CBD5E1';
        ctx.fillRect(36, 4, w - 72, 2);

        ctx.direction = 'rtl';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#4A5568';
        ctx.font = '600 20px "IBM Plex Sans Arabic", "Cairo", sans-serif';

        ctx.textAlign = 'right';
        ctx.fillText('صندوق الإشراف – ذوي محسن', w - 36, h * 0.58);

        ctx.textAlign = 'left';
        ctx.fillText(`صفحة ${pageNum} من ${pagesTotal}`, 36, h * 0.58);
      });

      if (footerImg) {
        pdf.addImage(
          footerImg,
          'PNG',
          0,
          pageHeight - footerHeightMm - 1,
          pageWidth,
          footerHeightMm,
          undefined,
          'FAST'
        );
      }
    };

    const paginatedElements = Array.from(
      element.querySelectorAll<HTMLElement>('[data-pdf-page]')
    );

    if (paginatedElements.length > 0) {
      const totalPages = paginatedElements.length;
      for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
        if (pageIdx > 0) pdf.addPage();
        const pageEl = paginatedElements[pageIdx];
        const captureWidth = Math.max(pageEl.scrollWidth, 920);
        const canvas = await html2canvas(pageEl, {
          scale: 2,
          useCORS: true,
          backgroundColor: '#ffffff',
          logging: false,
          width: captureWidth,
          windowWidth: captureWidth,
        });
        if (canvas.width === 0 || canvas.height === 0) {
          throw new Error('تعذر التقاط محتوى صفحة التقرير');
        }
        const imgData = canvas.toDataURL('image/png', 0.95);
        const rawMmHeight = (canvas.height / canvas.width) * contentWidth;
        const drawScale = rawMmHeight > availableHeightMm ? availableHeightMm / rawMmHeight : 1;
        const drawW = contentWidth * drawScale;
        const drawH = rawMmHeight * drawScale;
        const drawX = margins.left + (contentWidth - drawW) / 2;

        pdf.addImage(imgData, 'PNG', drawX, margins.top, drawW, drawH, undefined, 'FAST');
        addArabicHeaderFooter(pageIdx + 1, totalPages);
      }
    } else {
      const captureWidth = Math.max(element.scrollWidth, 920);
      const canvas = await html2canvas(element, {
        scale: 2,
        useCORS: true,
        backgroundColor: '#ffffff',
        logging: false,
        width: captureWidth,
        windowWidth: captureWidth,
      });

      if (canvas.width === 0 || canvas.height === 0) {
        throw new Error('تعذر التقاط محتوى التقرير للطباعة');
      }

      const pxPerMm = canvas.width / contentWidth;
      const sliceHeightPx = Math.max(1, Math.floor(availableHeightMm * pxPerMm));
      const totalPages = Math.max(1, Math.ceil(canvas.height / sliceHeightPx));

      for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
        if (pageIdx > 0) {
          pdf.addPage();
        }
        const sourceY = pageIdx * sliceHeightPx;
        const actualSliceHeightPx = Math.min(sliceHeightPx, canvas.height - sourceY);

        const pageCanvas = document.createElement('canvas');
        pageCanvas.width = canvas.width;
        pageCanvas.height = actualSliceHeightPx;
        const pageCtx = pageCanvas.getContext('2d');
        if (pageCtx) {
          pageCtx.fillStyle = '#FFFFFF';
          pageCtx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
          pageCtx.drawImage(
            canvas,
            0,
            sourceY,
            canvas.width,
            actualSliceHeightPx,
            0,
            0,
            canvas.width,
            actualSliceHeightPx
          );
        }

        const sliceMmHeight = actualSliceHeightPx / pxPerMm;
        const sliceDataUrl = pageCanvas.toDataURL('image/png', 0.95);
        pdf.addImage(
          sliceDataUrl,
          'PNG',
          margins.left,
          margins.top,
          contentWidth,
          sliceMmHeight,
          undefined,
          'FAST'
        );

        addArabicHeaderFooter(pageIdx + 1, totalPages);
      }
    }

    const finalFilename = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
    const ab = pdf.output('arraybuffer') as ArrayBuffer;
    const bytes = new Uint8Array(ab);
    const blob = new Blob([new Uint8Array(bytes).buffer], { type: 'application/pdf' });
    triggerBlobDownload(blob, finalFilename);

    return {
      blob,
      bytes,
      filename: finalFilename,
      mimeType: 'application/pdf',
      pageCount: pdf.getNumberOfPages(),
    };
  } catch (err) {
    // Automatic resilient fallback to pure Vector Arabic PDF if DOM capture fails
    if (options?.vectorFallbackOptions) {
      return downloadVectorArabicReportPdf({
        ...options.vectorFallbackOptions,
        filename,
        orientation,
        pageSize,
      });
    }
    throw err;
  } finally {
    element.dir = originalDir || 'rtl';
    element.style.cssText = originalStyle;
  }
}
