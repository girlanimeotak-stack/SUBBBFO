import {
  DateDisplayFormat,
  Due,
  Expense,
  FundSettings,
  Member,
  MemberYearSubscription,
  MonthCellStatus,
  PaymentRecord,
  SubscriptionStatus,
  YearConfig,
} from '../types';
import {
  calculateExactAge,
  filterFinanciallyEligibleMembers,
  getRiyadhTodayArabicDate,
  getRiyadhTodayIsoDate,
  isBirthDateFinanciallyEligible,
} from './ageEligibility';

export const APP_SYSTEM_INFO = {
  projectNameAr: 'صندوق الإشراف (ذوي محسن)',
  fundNameDefault: 'صندوق الإشراف',
  subNameDefault: 'ذوي محسن',
  englishName: 'Supervision Fund',
  currencySymbol: 'ر.س',
  currencyCode: 'SAR',
  currencyLabel: 'الريال السعودي (SAR)',
  timezone: 'Asia/Riyadh',
  calendarType: 'gregorian' as const,
  appVersion: '2.10.0',
  schemaVersion: '2.0',
} as const;

export const DEFAULT_FUND_SETTINGS: FundSettings = {
  fundName: APP_SYSTEM_INFO.fundNameDefault,
  englishName: APP_SYSTEM_INFO.englishName,
  subName: APP_SYSTEM_INFO.subNameDefault,
  currency: APP_SYSTEM_INFO.currencySymbol,
  city: 'الرياض',
  dateFormat: 'YYYY-MM-DD',
  calendarType: 'gregorian',
  timezone: APP_SYSTEM_INFO.timezone,
  notifyOnPayment: true,
  notifyOnOverdue: true,
  notifyOnMarriageAid: true,
  monthlyReminderDay: 25,
  compactTables: false,
  repeatMarriageAidPolicy: 'require_confirmation',
};

export function normalizeArabicSearch(input: string): string {
  if (!input) return '';
  return input
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // Remove Arabic diacritics
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/\s+/g, ' ');
}

export const ARABIC_MONTHS = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
];

export const BASELINE_ACTIVE_YEAR = 2026;

export function getCurrentFiscalYear(yearConfigs?: YearConfig[]): number {
  if (yearConfigs && yearConfigs.length > 0) {
    return getDefaultActiveYear(yearConfigs);
  }
  return BASELINE_ACTIVE_YEAR;
}

export function getDefaultActiveYear(yearConfigs: YearConfig[]): number {
  if (yearConfigs.length === 0) return BASELINE_ACTIVE_YEAR;
  const explicitlyCurrent = yearConfigs.find((y) => y.isCurrent === true);
  if (explicitlyCurrent) return explicitlyCurrent.year;

  const activeYears = yearConfigs
    .filter((y) => y.status === 'نشطة')
    .sort((a, b) => b.year - a.year);
  if (activeYears.length > 0) return activeYears[0].year;

  const nonFuture = yearConfigs
    .filter((y) => y.status !== 'قادمة')
    .sort((a, b) => b.year - a.year);
  if (nonFuture.length > 0) return nonFuture[0].year;

  return [...yearConfigs].sort((a, b) => a.year - b.year)[0].year;
}

export function isFutureScheduledYear(year: number, yearConfigs?: YearConfig[]): boolean {
  if (yearConfigs && yearConfigs.length > 0) {
    const cfg = yearConfigs.find((y) => y.year === year);
    if (cfg) {
      if (cfg.isCurrent) return false;
      if (cfg.status === 'قادمة') return true;
      if (cfg.status === 'نشطة' || cfg.status === 'مغلقة') return false;
    }
    const activeYear = getDefaultActiveYear(yearConfigs);
    const sameCalendarFamily = (year < 1700) === (activeYear < 1700);
    return sameCalendarFamily && year > activeYear;
  }
  if (year < 1700) return false;
  return year > BASELINE_ACTIVE_YEAR;
}

export function createDefaultSubscription(
  memberId: string,
  year: number,
  yearConfigs?: YearConfig[]
): MemberYearSubscription {
  const future = isFutureScheduledYear(year, yearConfigs);
  return {
    memberId,
    year,
    foundingStatus: future ? 'upcoming' : 'overdue',
    foundingPaidAmount: 0,
    months: Array(12).fill(future ? 'upcoming' : 'overdue') as MonthCellStatus[],
    monthPaidAmounts: Array(12).fill(0),
  };
}

export function isSubscriptionRowOverdue(
  sub: MemberYearSubscription | undefined,
  totals: SubscriptionTotals,
  year: number,
  yearConfigs?: YearConfig[]
): boolean {
  if (toHalalas(totals.remaining) <= 0) return false;
  if (!isFutureScheduledYear(year, yearConfigs)) return true;
  if (!sub) return false;
  const hasExplicitOverdueCell = sub.months.some((m) => m === 'overdue' || m === 'partial');
  return toHalalas(totals.totalPaid) > 0 || hasExplicitOverdueCell;
}

export function toHalalas(sar: number): number {
  const n = Number(sar);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

export function fromHalalas(halalas: number): number {
  if (!Number.isFinite(halalas)) return 0;
  return Math.round(halalas) / 100;
}

export function roundCurrency(sar: number): number {
  return fromHalalas(toHalalas(sar));
}

export function addCurrency(...values: number[]): number {
  const sumH = values.reduce((acc, v) => acc + toHalalas(v), 0);
  return fromHalalas(sumH);
}

export function subtractCurrency(a: number, b: number): number {
  return fromHalalas(toHalalas(a) - toHalalas(b));
}

export function distributeAmountExactly(totalAmount: number, count: number): number[] {
  if (count <= 0) return [];
  const totalH = Math.max(0, toHalalas(totalAmount));
  const baseH = Math.floor(totalH / count);
  const remH = totalH % count;
  return Array.from({ length: count }, (_, idx) =>
    fromHalalas(baseH + (idx < remH ? 1 : 0))
  );
}

export function formatNumber(value: number): string {
  const clean = roundCurrency(value);
  return clean.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export function formatCurrency(value: number, currency = 'ر.س'): string {
  const formatted = formatNumber(value);
  return currency ? `${formatted} ${currency}` : formatted;
}

export function getTodayIsoDate(referenceDate?: Date | string): string {
  return getRiyadhTodayIsoDate(referenceDate);
}

export function getTodayArabicDate(referenceDate?: Date | string): string {
  return getRiyadhTodayArabicDate(referenceDate);
}

/**
 * Formats a Gregorian date/timestamp strictly according to the selected display format
 * in Asia/Riyadh timezone, without mutating stored ISO dates or birthDates.
 */
export function formatDisplayDate(
  input: Date | string | { toDate?: () => Date; seconds?: number } | null | undefined,
  dateFormat: DateDisplayFormat = 'YYYY-MM-DD',
  options?: { includeTime?: boolean; timeZone?: string }
): string {
  if (!input) return '—';
  const timeZone = options?.timeZone || APP_SYSTEM_INFO.timezone;

  // Preserve exact YYYY-MM-DD calendar date when formatting date-only ISO strings
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim()) && !options?.includeTime) {
    const clean = input.trim();
    const [yyyy, mm, dd] = clean.split('-');
    if (dateFormat === 'DD/MM/YYYY') {
      return `${dd}/${mm}/${yyyy}`;
    }
    if (dateFormat === 'ar-SA') {
      const mIdx = Number(mm) - 1;
      const monthName = ARABIC_MONTHS[mIdx] ?? mm;
      return `${Number(dd)} ${monthName} ${yyyy}`;
    }
    return clean;
  }

  let dateObj: Date | null = null;
  if (input instanceof Date) {
    dateObj = input;
  } else if (typeof input === 'string') {
    const parsed = new Date(input);
    if (!Number.isNaN(parsed.getTime())) dateObj = parsed;
  } else if (typeof input === 'object') {
    if (typeof input.toDate === 'function') {
      dateObj = input.toDate();
    } else if (typeof input.seconds === 'number') {
      dateObj = new Date(input.seconds * 1000);
    }
  }

  if (!dateObj || Number.isNaN(dateObj.getTime())) return '—';

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    calendar: 'gregory',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(dateObj);

  const getPart = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const yyyy = getPart('year');
  const mm = getPart('month');
  const dd = getPart('day');
  const hh = getPart('hour') === '24' ? '00' : getPart('hour');
  const min = getPart('minute');
  const sec = getPart('second');

  let datePart: string;
  if (dateFormat === 'DD/MM/YYYY') {
    datePart = `${dd}/${mm}/${yyyy}`;
  } else if (dateFormat === 'ar-SA') {
    const monthName = ARABIC_MONTHS[Number(mm) - 1] ?? mm;
    datePart = `${Number(dd)} ${monthName} ${yyyy}`;
  } else {
    datePart = `${yyyy}-${mm}-${dd}`;
  }

  return options?.includeTime ? `${datePart} ${hh}:${min}:${sec}` : datePart;
}

// Age utilities for fund eligibility (15+ full Gregorian years, Asia/Riyadh)
export function getAge(birthDate: string, referenceDate?: Date | string): number {
  return calculateExactAge(birthDate, referenceDate) ?? 0;
}

export function isEligibleForFund(birthDate: string, referenceDate?: Date | string): boolean {
  return isBirthDateFinanciallyEligible(birthDate, referenceDate);
}

export function getEligibleMembers(members: Member[], referenceDate?: Date | string): Member[] {
  return filterFinanciallyEligibleMembers(members, { referenceDate });
}

export function getMonthPaidAmounts(
  sub: MemberYearSubscription,
  config: YearConfig
): number[] {
  return Array.from({ length: config.monthsCount }, (_, idx) => {
    const explicit = sub.monthPaidAmounts?.[idx];
    if (explicit !== undefined) {
      return Math.min(config.monthlyFee, Math.max(0, roundCurrency(explicit)));
    }
    const status = sub.months[idx];
    if (status === 'paid') return config.monthlyFee;
    if (status === 'partial') return roundCurrency(config.monthlyFee / 2);
    return 0;
  });
}

export interface SubscriptionTotals {
  foundingDue: number;
  foundingPaid: number;
  foundingRemaining: number;
  monthsDue: number;
  monthsPaid: number;
  monthsRemaining: number;
  monthPaidAmounts: number[];
  totalDue: number;
  totalPaid: number;
  remaining: number;
  overdueMonths: string[];
  unpaidMonthIndices: number[];
  paidMonthsCount: number;
  overdueMonthsCount: number;
  partialMonthsCount: number;
}

export function computeMemberYearTotals(
  sub: MemberYearSubscription | undefined,
  config: YearConfig | undefined,
  yearConfigs?: YearConfig[]
): SubscriptionTotals {
  if (!sub || !config) {
    return {
      foundingDue: 0,
      foundingPaid: 0,
      foundingRemaining: 0,
      monthsDue: 0,
      monthsPaid: 0,
      monthsRemaining: 0,
      monthPaidAmounts: [],
      totalDue: 0,
      totalPaid: 0,
      remaining: 0,
      overdueMonths: [],
      unpaidMonthIndices: [],
      paidMonthsCount: 0,
      overdueMonthsCount: 0,
      partialMonthsCount: 0,
    };
  }

  const foundingDue = roundCurrency(config.foundingFee);
  const foundingPaid = Math.min(foundingDue, Math.max(0, roundCurrency(sub.foundingPaidAmount || 0)));
  const foundingRemaining = Math.max(0, subtractCurrency(foundingDue, foundingPaid));

  const monthPaidAmounts = getMonthPaidAmounts(sub, config);
  const futureYear = isFutureScheduledYear(sub.year, yearConfigs ?? [config]);

  let paidMonthsCount = 0;
  let overdueMonthsCount = 0;
  let partialMonthsCount = 0;
  const overdueMonths: string[] = [];
  const unpaidMonthIndices: number[] = [];

  for (let idx = 0; idx < config.monthsCount; idx++) {
    const paidForMonth = monthPaidAmounts[idx] ?? 0;
    const cellStatus = sub.months[idx] ?? (futureYear ? 'upcoming' : 'overdue');

    if (toHalalas(paidForMonth) >= toHalalas(config.monthlyFee) && config.monthlyFee > 0) {
      paidMonthsCount += 1;
    } else if (toHalalas(paidForMonth) > 0 || cellStatus === 'partial') {
      partialMonthsCount += 1;
      overdueMonths.push(ARABIC_MONTHS[idx]);
      unpaidMonthIndices.push(idx);
    } else {
      unpaidMonthIndices.push(idx);
      if (cellStatus === 'overdue' || (!futureYear && cellStatus === 'upcoming')) {
        overdueMonthsCount += 1;
        overdueMonths.push(ARABIC_MONTHS[idx]);
      }
    }
  }

  const monthsDue = roundCurrency(config.monthlyFee * config.monthsCount);
  const monthsPaid = addCurrency(...monthPaidAmounts);
  const monthsRemaining = Math.max(0, subtractCurrency(monthsDue, monthsPaid));

  const totalDue = addCurrency(foundingDue, monthsDue);
  const totalPaid = addCurrency(foundingPaid, monthsPaid);
  const remaining = Math.max(0, subtractCurrency(totalDue, totalPaid));

  return {
    foundingDue,
    foundingPaid,
    foundingRemaining,
    monthsDue,
    monthsPaid,
    monthsRemaining,
    monthPaidAmounts,
    totalDue,
    totalPaid,
    remaining,
    overdueMonths,
    unpaidMonthIndices,
    paidMonthsCount,
    overdueMonthsCount,
    partialMonthsCount,
  };
}

export function deriveSubscriptionCellStatuses(
  sub: MemberYearSubscription,
  config: YearConfig
): MemberYearSubscription {
  const paidAmounts = getMonthPaidAmounts(sub, config);
  const months: MonthCellStatus[] = paidAmounts.map((amt, idx) => {
    const amtH = toHalalas(amt);
    const feeH = toHalalas(config.monthlyFee);
    if (feeH > 0 && amtH >= feeH) return 'paid';
    if (amtH > 0) return 'partial';
    return sub.months[idx] === 'upcoming' ? 'upcoming' : 'overdue';
  });

  const foundingH = toHalalas(sub.foundingPaidAmount);
  const foundingFeeH = toHalalas(config.foundingFee);
  const foundingStatus: MemberYearSubscription['foundingStatus'] =
    foundingFeeH === 0 || foundingH >= foundingFeeH
      ? 'paid'
      : foundingH > 0
        ? 'partial'
        : 'overdue';

  return {
    ...sub,
    foundingPaidAmount: Math.min(config.foundingFee, Math.max(0, roundCurrency(sub.foundingPaidAmount))),
    foundingStatus,
    months,
    monthPaidAmounts: paidAmounts,
  };
}

/**
 * Applies a payment amount to a MemberYearSubscription using exact halala math.
 * Supports:
 * - Paying toward founding fee first (or explicitly via allocatedToFounding)
 * - Distributing across specific allocatedMonthIndices, or sequentially across unpaid months 0..11
 */
export function applyPaymentToSubscription(
  sub: MemberYearSubscription,
  config: YearConfig,
  paymentAmount: number,
  options?: {
    allocatedToFounding?: number;
    allocatedMonthIndices?: number[];
  }
): MemberYearSubscription {
  let remainingH = toHalalas(paymentAmount);
  if (remainingH <= 0) return sub;

  const foundingFeeH = toHalalas(config.foundingFee);
  let foundingPaidH = toHalalas(sub.foundingPaidAmount);
  const monthPaidH = getMonthPaidAmounts(sub, config).map((a) => toHalalas(a));
  const monthlyFeeH = toHalalas(config.monthlyFee);

  // 1. Apply to founding fee if requested or if no specific months were picked
  const foundingRoomH = Math.max(0, foundingFeeH - foundingPaidH);
  if (foundingRoomH > 0) {
    if (options?.allocatedToFounding !== undefined) {
      const targetFoundingH = Math.min(
        remainingH,
        foundingRoomH,
        Math.max(0, toHalalas(options.allocatedToFounding))
      );
      foundingPaidH += targetFoundingH;
      remainingH -= targetFoundingH;
    } else if (!options?.allocatedMonthIndices || options.allocatedMonthIndices.length === 0) {
      const appliedFoundingH = Math.min(remainingH, foundingRoomH);
      foundingPaidH += appliedFoundingH;
      remainingH -= appliedFoundingH;
    }
  }

  // 2. Apply remaining amount across target month indices first, then any remaining unpaid months
  const targetOrder: number[] = [];
  if (options?.allocatedMonthIndices && options.allocatedMonthIndices.length > 0) {
    options.allocatedMonthIndices.forEach((idx) => {
      if (idx >= 0 && idx < config.monthsCount && !targetOrder.includes(idx)) {
        targetOrder.push(idx);
      }
    });
  }
  for (let i = 0; i < config.monthsCount; i++) {
    if (!targetOrder.includes(i)) targetOrder.push(i);
  }

  for (const idx of targetOrder) {
    if (remainingH <= 0) break;
    const roomH = Math.max(0, monthlyFeeH - monthPaidH[idx]);
    if (roomH > 0) {
      const addH = Math.min(remainingH, roomH);
      monthPaidH[idx] += addH;
      remainingH -= addH;
    }
  }

  // If still remaining (e.g. founding wasn't targeted originally), put into founding room
  if (remainingH > 0 && foundingPaidH < foundingFeeH) {
    const extraF = Math.min(remainingH, foundingFeeH - foundingPaidH);
    foundingPaidH += extraF;
    remainingH -= extraF;
  }

  const nextSub: MemberYearSubscription = {
    ...sub,
    foundingPaidAmount: fromHalalas(foundingPaidH),
    monthPaidAmounts: monthPaidH.map(fromHalalas),
  };
  return deriveSubscriptionCellStatuses(nextSub, config);
}

/**
 * Reverses a payment amount (used when editing an existing payment).
 */
export function reversePaymentFromSubscription(
  sub: MemberYearSubscription,
  config: YearConfig,
  paymentAmount: number,
  options?: {
    allocatedToFounding?: number;
    allocatedMonthIndices?: number[];
  }
): MemberYearSubscription {
  let removeH = toHalalas(paymentAmount);
  if (removeH <= 0) return sub;

  let foundingPaidH = toHalalas(sub.foundingPaidAmount);
  const monthPaidH = getMonthPaidAmounts(sub, config).map((a) => toHalalas(a));

  const targetOrder: number[] = [];
  if (options?.allocatedMonthIndices && options.allocatedMonthIndices.length > 0) {
    [...options.allocatedMonthIndices].reverse().forEach((idx) => {
      if (idx >= 0 && idx < config.monthsCount && !targetOrder.includes(idx)) {
        targetOrder.push(idx);
      }
    });
  }
  for (let i = config.monthsCount - 1; i >= 0; i--) {
    if (!targetOrder.includes(i)) targetOrder.push(i);
  }

  // Reverse from months in reverse order first
  for (const idx of targetOrder) {
    if (removeH <= 0) break;
    if (monthPaidH[idx] > 0) {
      const takeH = Math.min(removeH, monthPaidH[idx]);
      monthPaidH[idx] -= takeH;
      removeH -= takeH;
    }
  }

  if (removeH > 0 && foundingPaidH > 0) {
    const takeF = Math.min(removeH, foundingPaidH);
    foundingPaidH -= takeF;
    removeH -= takeF;
  }

  const nextSub: MemberYearSubscription = {
    ...sub,
    foundingPaidAmount: fromHalalas(foundingPaidH),
    monthPaidAmounts: monthPaidH.map(fromHalalas),
  };
  return deriveSubscriptionCellStatuses(nextSub, config);
}

export function deriveMemberOverallStatus(
  memberId: string,
  subscriptions: MemberYearSubscription[],
  yearConfigs: YearConfig[],
  dues?: Due[]
): SubscriptionStatus {
  const memberDues = dues ? dues.filter((d) => d.memberId === memberId) : [];
  if (memberDues.length > 0) {
    let totalDueH = 0;
    let totalPaidH = 0;
    let totalRemainingH = 0;
    let hasPartial = false;
    let overdueCount = 0;
    let evaluatedCount = 0;

    for (const due of memberDues) {
      const paidH = due.amountPaidHalalas ?? toHalalas(due.amountPaid);
      const dueH = due.amountDueHalalas ?? toHalalas(due.amountDue);
      const remH = due.amountRemainingHalalas ?? toHalalas(due.amountRemaining);
      if (isFutureScheduledYear(due.year, yearConfigs) && due.status === 'upcoming' && paidH === 0) {
        continue;
      }
      evaluatedCount += 1;
      totalDueH += dueH;
      totalPaidH += paidH;
      totalRemainingH += remH;
      if (due.status === 'partial' || (paidH > 0 && remH > 0)) {
        hasPartial = true;
      }
      if (due.status === 'overdue') {
        overdueCount += 1;
      }
    }

    if (evaluatedCount === 0) return 'مسدد';
    if (totalDueH > 0 && totalRemainingH === 0) return 'مسدد';
    if (totalPaidH === 0) return 'متأخر';
    if (hasPartial || overdueCount < 5) return 'مسدد جزئياً';
    return 'متأخر';
  }

  const memberSubs = subscriptions.filter((s) => s.memberId === memberId);
  if (memberSubs.length === 0) return 'متأخر';

  let totalDueH = 0;
  let totalPaidH = 0;
  let totalRemainingH = 0;
  let hasPartial = false;
  let overdueMonthsCount = 0;
  let evaluatedCount = 0;

  memberSubs.forEach((sub) => {
    const cfg = yearConfigs.find((y) => y.year === sub.year);
    if (!cfg) return;
    const totals = computeMemberYearTotals(sub, cfg, yearConfigs);
    const hasExplicitOverdue = sub.months.some((m) => m === 'overdue' || m === 'partial');
    if (isFutureScheduledYear(sub.year, yearConfigs) && toHalalas(totals.totalPaid) === 0 && !hasExplicitOverdue) {
      return;
    }
    evaluatedCount += 1;
    totalDueH += toHalalas(totals.totalDue);
    totalPaidH += toHalalas(totals.totalPaid);
    totalRemainingH += toHalalas(totals.remaining);
    if (totals.partialMonthsCount > 0 || sub.foundingStatus === 'partial') {
      hasPartial = true;
    }
    overdueMonthsCount += totals.overdueMonthsCount;
  });

  if (evaluatedCount === 0) return 'مسدد';
  if (totalDueH > 0 && totalRemainingH === 0) return 'مسدد';
  if (totalPaidH === 0) return 'متأخر';
  if (hasPartial || overdueMonthsCount < 5) return 'مسدد جزئياً';
  return 'متأخر';
}

export function recalculateExpensesRunningBalance(
  expenses: Expense[],
  totalFundRevenue: number
): Expense[] {
  // Sort oldest-to-newest by date then id so running balances reflect chronological order
  const chronological = [...expenses].sort((a, b) => {
    const dateDiff = a.date.localeCompare(b.date);
    if (dateDiff !== 0) return dateDiff;
    return a.id.localeCompare(b.id);
  });

  let runningBalanceH = toHalalas(totalFundRevenue);
  const updatedMap = new Map<string, Expense>();

  chronological.forEach((exp) => {
    const before = fromHalalas(runningBalanceH);
    const reversed = Boolean(exp.isReversed) || exp.status === 'معكوس';
    if (!reversed) {
      runningBalanceH -= toHalalas(exp.amount);
    }
    const after = fromHalalas(runningBalanceH);
    updatedMap.set(exp.id, {
      ...exp,
      balanceBefore: before,
      balanceAfter: after,
    });
  });

  return expenses.map((e) => updatedMap.get(e.id) ?? e);
}

export function isEffectivePayment(
  payment: Pick<PaymentRecord, 'entryType' | 'isReversed'>
): boolean {
  return payment.entryType !== 'reversal' && !payment.isReversed;
}

export function sumEffectivePayments(payments: PaymentRecord[]): number {
  return fromHalalas(
    payments.filter(isEffectivePayment).reduce((acc, p) => acc + toHalalas(p.amount), 0)
  );
}

export function buildMonthlyFinancialSeries(
  payments: PaymentRecord[],
  expenses: Expense[],
  year: number
): { month: string; revenue: number; expenses: number }[] {
  const effectivePayments = payments.filter(isEffectivePayment);
  const activeExpenses = expenses.filter((e) => !e.isReversed && e.status !== 'معكوس');
  return ARABIC_MONTHS.map((month, idx) => {
    const monthStr = String(idx + 1).padStart(2, '0');
    const yearMonthPrefix = `${year}-${monthStr}`;

    const revH = effectivePayments
      .filter((p) => p.year === year || p.date.startsWith(`${year}-`))
      .filter((p) => {
        if (p.date.startsWith(yearMonthPrefix)) return true;
        // Support Hijri fiscal year where Gregorian payment date falls in same month slot when year !== Gregorian year
        if (p.year === year && !p.date.startsWith(`${year}-`)) {
          return p.date.slice(5, 7) === monthStr;
        }
        return false;
      })
      .reduce((acc, p) => acc + toHalalas(p.amount), 0);

    const expH = activeExpenses
      .filter((e) => e.year === year || e.date.startsWith(`${year}-`))
      .filter((e) => {
        if (e.date.startsWith(yearMonthPrefix)) return true;
        if (e.year === year && !e.date.startsWith(`${year}-`)) {
          return e.date.slice(5, 7) === monthStr;
        }
        return false;
      })
      .reduce((acc, e) => acc + toHalalas(e.amount), 0);

    return {
      month,
      revenue: fromHalalas(revH),
      expenses: fromHalalas(expH),
    };
  });
}

/**
 * Builds collection performance data for the CollectionPerformanceChart.
 * Returns month-by-month collection rate (collected / due * 100).
 */
export function buildCollectionPerformanceSeries(
  members: Member[],
  payments: PaymentRecord[],
  subscriptions: MemberYearSubscription[],
  yearConfigs: YearConfig[],
  year: number
): { month: string; due: number; collected: number; rate: number }[] {
  const config = yearConfigs.find((y) => y.year === year);
  if (!config) return ARABIC_MONTHS.map(month => ({ month, due: 0, collected: 0, rate: 0 }));

  // Get all eligible active members (or members who already hold a subscription record for this year)
  const activeMembers = members.filter(
    (m) =>
      (m.memberStatus === 'نشط' && isEligibleForFund(m.birthDate)) ||
      subscriptions.some((s) => s.memberId === m.id && s.year === year)
  );
  const memberIds = new Set(activeMembers.map(m => m.id));

  // Get effective (non-reversed) payments for this year, scoped to active members
  const yearPayments = payments.filter((p) => {
    if (!isEffectivePayment(p)) return false;
    if (p.year !== year && !p.date.startsWith(`${year}-`)) return false;
    return memberIds.has(p.memberId);
  });

  // For each month, calculate total due vs collected
  return ARABIC_MONTHS.map((month, idx) => {
    const monthIdx = idx; // 0-11
    
    // Calculate total due for this month across all active members
    let totalDueH = 0;
    activeMembers.forEach(member => {
      const sub = subscriptions.find(s => s.memberId === member.id && s.year === year);
      if (sub && sub.months[monthIdx]) {
        const status = sub.months[monthIdx];
        // Only count months that are not 'upcoming' (future year)
        if (status !== 'upcoming') {
          totalDueH += toHalalas(config.monthlyFee);
        }
      }
    });

    // Calculate collected for this month (filter payments by month)
    const monthStr = String(idx + 1).padStart(2, '0');
    const yearMonthPrefix = `${year}-${monthStr}`;
    const collectedH = yearPayments
      .filter(p => p.date.startsWith(yearMonthPrefix))
      .reduce((acc, p) => acc + toHalalas(p.amount), 0);

    const due = fromHalalas(totalDueH);
    const collected = fromHalalas(collectedH);
    const rate = due > 0 ? Math.round((collected / due) * 100) : 0;

    return { month: ARABIC_MONTHS[idx], due, collected, rate: Math.min(rate, 100) };
  });
}
