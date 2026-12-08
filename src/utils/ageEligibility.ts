export const MINIMUM_FINANCIAL_ELIGIBILITY_AGE = 15;
export const MIN_BIRTH_YEAR = 1900;
export const RIYADH_TIMEZONE = 'Asia/Riyadh';

export const INCOMPLETE_BIRTHDATE_MESSAGE =
  'تعذر التحقق من عمر العضو، يرجى استكمال تاريخ الميلاد.';
export const UNDERAGE_QITTA_WARNING_MESSAGE =
  'لا يمكن اختيار الأعضاء دون 15 عاماً';

export const ELIGIBLE_LABEL = 'مؤهل مالياً';
export const INELIGIBLE_UNDERAGE_LABEL = 'غير مؤهل مالياً حالياً';
export const INCOMPLETE_DATA_LABEL = 'تاريخ الميلاد غير مكتمل';

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const ARABIC_WEEKDAYS = [
  'الأحد',
  'الإثنين',
  'الثلاثاء',
  'الأربعاء',
  'الخميس',
  'الجمعة',
  'السبت',
];

const ARABIC_GREGORIAN_MONTHS = [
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

export interface ParsedGregorianDate {
  year: number;
  month: number;
  day: number;
  iso: string;
}

export interface RiyadhDateParts extends ParsedGregorianDate {
  weekday: number;
}

export function isGregorianLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function parseGregorianIsoDate(dateStr?: string | null): ParsedGregorianDate | null {
  if (typeof dateStr !== 'string') return null;
  const trimmed = dateStr.trim();
  const match = ISO_DATE_ONLY_RE.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return null;
  }
  if (year < 1800 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return null;
  }

  return {
    year,
    month,
    day,
    iso: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

export function getRiyadhDateParts(referenceDate?: Date | string): RiyadhDateParts {
  if (typeof referenceDate === 'string') {
    const dateOnly = parseGregorianIsoDate(referenceDate);
    if (dateOnly) {
      const weekday = new Date(
        Date.UTC(dateOnly.year, dateOnly.month - 1, dateOnly.day)
      ).getUTCDay();
      return { ...dateOnly, weekday };
    }
  }

  const instant =
    referenceDate instanceof Date
      ? referenceDate
      : typeof referenceDate === 'string' && referenceDate.trim()
        ? new Date(referenceDate)
        : new Date();

  const safeInstant = Number.isNaN(instant.getTime()) ? new Date() : instant;

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: RIYADH_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  });

  const parts = formatter.formatToParts(safeInstant);
  const year = Number(parts.find((p) => p.type === 'year')?.value ?? 0);
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? 1);
  const day = Number(parts.find((p) => p.type === 'day')?.value ?? 1);
  const weekdayShort = parts.find((p) => p.type === 'weekday')?.value ?? '';
  const weekday =
    WEEKDAY_MAP[weekdayShort] ?? new Date(Date.UTC(year, month - 1, day)).getUTCDay();

  return {
    year,
    month,
    day,
    weekday,
    iso: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

export function getRiyadhTodayIsoDate(referenceDate?: Date | string): string {
  return getRiyadhDateParts(referenceDate).iso;
}

export function getRiyadhTodayArabicDate(referenceDate?: Date | string): string {
  const parts = getRiyadhDateParts(referenceDate);
  return `${ARABIC_WEEKDAYS[parts.weekday]}، ${parts.day} ${ARABIC_GREGORIAN_MONTHS[parts.month - 1]} ${parts.year} م`;
}

export type BirthDateValidationCode =
  | 'EMPTY'
  | 'INVALID_FORMAT'
  | 'INVALID_CALENDAR_DATE'
  | 'FUTURE_DATE'
  | 'OUT_OF_RANGE';

export type BirthDateValidationResult =
  | { valid: true; normalized: string; parsed: ParsedGregorianDate }
  | { valid: false; code: BirthDateValidationCode; error: string };

export function validateBirthDate(
  birthDate?: string | null,
  options?: { referenceDate?: Date | string }
): BirthDateValidationResult {
  const raw = typeof birthDate === 'string' ? birthDate.trim() : '';
  if (!raw) {
    return {
      valid: false,
      code: 'EMPTY',
      error: 'يرجى تحديد تاريخ الميلاد.',
    };
  }

  if (!ISO_DATE_ONLY_RE.test(raw)) {
    return {
      valid: false,
      code: 'INVALID_FORMAT',
      error: 'تاريخ الميلاد غير صالح. يرجى استخدام الصيغة الميلادية الصحيحة (YYYY-MM-DD).',
    };
  }

  const parsed = parseGregorianIsoDate(raw);
  if (!parsed) {
    return {
      valid: false,
      code: 'INVALID_CALENDAR_DATE',
      error: 'تاريخ الميلاد غير صالح وفق التقويم الميلادي.',
    };
  }

  if (parsed.year < MIN_BIRTH_YEAR) {
    return {
      valid: false,
      code: 'OUT_OF_RANGE',
      error: `سنة الميلاد يجب أن تكون ${MIN_BIRTH_YEAR}م أو أحدث.`,
    };
  }

  const today = getRiyadhDateParts(options?.referenceDate);
  if (parsed.iso > today.iso) {
    return {
      valid: false,
      code: 'FUTURE_DATE',
      error: 'تاريخ الميلاد لا يمكن أن يكون في المستقبل.',
    };
  }

  return {
    valid: true,
    normalized: parsed.iso,
    parsed,
  };
}

export function computeFifteenthBirthdayIso(birth: ParsedGregorianDate): string {
  const targetYear = birth.year + MINIMUM_FINANCIAL_ELIGIBILITY_AGE;
  if (birth.month === 2 && birth.day === 29 && !isGregorianLeapYear(targetYear)) {
    return `${String(targetYear).padStart(4, '0')}-03-01`;
  }
  return `${String(targetYear).padStart(4, '0')}-${String(birth.month).padStart(2, '0')}-${String(birth.day).padStart(2, '0')}`;
}

function diffCalendarDays(fromIso: string, toIso: string): number {
  const a = parseGregorianIsoDate(fromIso);
  const b = parseGregorianIsoDate(toIso);
  if (!a || !b) return 0;
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msB - msA) / 86400000);
}

export type AgeEligibilityStatus = 'eligible' | 'underage' | 'incomplete_birthdate';

export interface AgeEligibilityDetails {
  valid: boolean;
  status: AgeEligibilityStatus;
  isEligible: boolean;
  years: number | null;
  months: number | null;
  days: number | null;
  normalizedBirthDate: string;
  referenceDateIso: string;
  fifteenthBirthdayIso: string | null;
  daysUntilEligible: number | null;
  arabicLabel: string;
  shortAgeLabel: string;
  badgeTone: 'success' | 'warning' | 'danger';
  message: string;
}

export function calculateAgeDetails(
  birthDate?: string | null,
  referenceDate?: Date | string
): AgeEligibilityDetails {
  const today = getRiyadhDateParts(referenceDate);
  const validation = validateBirthDate(birthDate, { referenceDate: today.iso });

  if (!validation.valid) {
    return {
      valid: false,
      status: 'incomplete_birthdate',
      isEligible: false,
      years: null,
      months: null,
      days: null,
      normalizedBirthDate: typeof birthDate === 'string' ? birthDate.trim() : '',
      referenceDateIso: today.iso,
      fifteenthBirthdayIso: null,
      daysUntilEligible: null,
      arabicLabel: INCOMPLETE_DATA_LABEL,
      shortAgeLabel: 'غير محدد',
      badgeTone: 'danger',
      message: INCOMPLETE_BIRTHDATE_MESSAGE,
    };
  }

  const birth = validation.parsed;
  let years = today.year - birth.year;
  let months = today.month - birth.month;
  let days = today.day - birth.day;

  if (days < 0) {
    const prevMonthLastDay = new Date(Date.UTC(today.year, today.month - 1, 0)).getUTCDate();
    days += prevMonthLastDay;
    months -= 1;
  }

  if (months < 0) {
    months += 12;
    years -= 1;
  }

  const fifteenthBirthdayIso = computeFifteenthBirthdayIso(birth);
  const isEligible = today.iso >= fifteenthBirthdayIso && years >= MINIMUM_FINANCIAL_ELIGIBILITY_AGE;
  const daysUntilEligible = isEligible ? 0 : Math.max(1, diffCalendarDays(today.iso, fifteenthBirthdayIso));

  return {
    valid: true,
    status: isEligible ? 'eligible' : 'underage',
    isEligible,
    years,
    months,
    days,
    normalizedBirthDate: birth.iso,
    referenceDateIso: today.iso,
    fifteenthBirthdayIso,
    daysUntilEligible,
    arabicLabel: isEligible ? ELIGIBLE_LABEL : INELIGIBLE_UNDERAGE_LABEL,
    shortAgeLabel: `${years} سنة`,
    badgeTone: isEligible ? 'success' : 'warning',
    message: isEligible
      ? `العضو مؤهل مالياً (${years} سنة) ويدخل في جميع المستحقات والعمليات المالية.`
      : `العمر الحالي ${years} سنة — غير مؤهل مالياً حتى إتمام 15 سنة بتاريخ ${fifteenthBirthdayIso}.`,
  };
}

export function calculateExactAge(
  birthDate?: string | null,
  referenceDate?: Date | string
): number | null {
  return calculateAgeDetails(birthDate, referenceDate).years;
}

export function isBirthDateFinanciallyEligible(
  birthDate?: string | null,
  referenceDate?: Date | string
): boolean {
  return calculateAgeDetails(birthDate, referenceDate).isEligible;
}

export function isMemberFinanciallyEligible(
  member: { birthDate?: string | null; memberStatus?: string } | null | undefined,
  options?: { requireActiveStatus?: boolean; referenceDate?: Date | string }
): boolean {
  if (!member) return false;
  if (options?.requireActiveStatus && member.memberStatus !== 'نشط') {
    return false;
  }
  return calculateAgeDetails(member.birthDate, options?.referenceDate).isEligible;
}

export function filterFinanciallyEligibleMembers<
  T extends { birthDate?: string | null; memberStatus?: string },
>(
  members: T[],
  options?: { requireActiveStatus?: boolean; referenceDate?: Date | string }
): T[] {
  return members.filter((m) => isMemberFinanciallyEligible(m, options));
}

export function partitionMembersByAgeEligibility<
  T extends { birthDate?: string | null; memberStatus?: string },
>(members: T[], referenceDate?: Date | string): {
  all: T[];
  eligibleAge: T[];
  eligibleActive: T[];
  underage: T[];
  incompleteBirthDate: T[];
  inactive: T[];
} {
  const eligibleAge: T[] = [];
  const eligibleActive: T[] = [];
  const underage: T[] = [];
  const incompleteBirthDate: T[] = [];
  const inactive: T[] = [];

  for (const m of members) {
    const details = calculateAgeDetails(m.birthDate, referenceDate);
    if (!details.valid) {
      incompleteBirthDate.push(m);
    } else if (details.isEligible) {
      eligibleAge.push(m);
      if (m.memberStatus === 'نشط') {
        eligibleActive.push(m);
      }
    } else {
      underage.push(m);
    }
    if (m.memberStatus !== 'نشط') {
      inactive.push(m);
    }
  }

  return {
    all: members,
    eligibleAge,
    eligibleActive,
    underage,
    incompleteBirthDate,
    inactive,
  };
}
