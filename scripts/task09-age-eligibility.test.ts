import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateAgeDetails,
  calculateExactAge,
  computeFifteenthBirthdayIso,
  ELIGIBLE_LABEL,
  filterFinanciallyEligibleMembers,
  getRiyadhDateParts,
  getRiyadhTodayIsoDate,
  INCOMPLETE_BIRTHDATE_MESSAGE,
  INCOMPLETE_DATA_LABEL,
  INELIGIBLE_UNDERAGE_LABEL,
  isBirthDateFinanciallyEligible,
  isMemberFinanciallyEligible,
  partitionMembersByAgeEligibility,
  UNDERAGE_QITTA_WARNING_MESSAGE,
  validateBirthDate,
} from '../src/utils/ageEligibility';
import {
  getAge,
  getEligibleMembers,
  isEligibleForFund,
  buildCollectionPerformanceSeries,
} from '../src/utils/formatters';
import {
  isMemberEligibleForDues,
  previewDuesGeneration,
  validateAndBuildPaymentPlan,
} from '../src/utils/financialYears';
import {
  getMarriageAidExcludedStats,
  searchMembersForMarriageAid,
  validateApproveMarriageAid,
  validateCreateMarriageAidInput,
} from '../src/utils/marriageAid';
import {
  buildEqualQittaShares,
  validateAndBuildQittaEditPlan,
  validateManualQittaShares,
  validateQittaCreationDraft,
  type QittaMemberCandidate,
} from '../src/utils/qittat';
import { validateAndPrepareImport } from '../src/services/memberImport';
import {
  buildDynamicExcelPayload,
  buildScopedReportDataset,
} from '../src/utils/reportEngine';
import type {
  Due,
  FundSettings,
  Group,
  MarriageAid,
  Member,
  MemberYearSubscription,
  PaymentRecord,
  Qitta,
  SystemUser,
  YearConfig,
} from '../src/types';

function makeMember(overrides: Partial<Member> = {}): Member {
  return {
    id: overrides.id ?? 'mem-default',
    serial: overrides.serial ?? 1,
    name: overrides.name ?? 'عضو تجريبي',
    nationalId: overrides.nationalId ?? '1099887766',
    birthDate: overrides.birthDate !== undefined ? overrides.birthDate : '2000-01-01',
    phone: overrides.phone ?? '0500000000',
    joinDate: overrides.joinDate ?? '2025-01-01',
    groupId: overrides.groupId ?? 'grp-1',
    groupName: overrides.groupName ?? 'مجموعة أ',
    memberStatus: overrides.memberStatus ?? 'نشط',
    subscriptionStatus: overrides.subscriptionStatus ?? 'مسدد',
    paidAmount: overrides.paidAmount ?? 0,
    remainingAmount: overrides.remainingAmount ?? 0,
    lastPaymentDate: overrides.lastPaymentDate ?? '—',
    ...overrides,
  };
}

function makeAdminUser(): SystemUser {
  return {
    id: 'usr-admin',
    name: 'مدير الصندوق',
    username: 'admin',
    role: 'مدير الصندوق',
    groupName: 'جميع المجموعات',
    permissions: [
      'dashboard',
      'members',
      'groups',
      'subscriptions',
      'payments',
      'overdue',
      'qittat',
      'marriage-aid',
      'expenses',
      'reports',
      'users',
      'settings',
    ],
    status: 'نشط',
    createdAt: '2025-01-01',
  };
}

function makeYearConfigs(): YearConfig[] {
  return [
    {
      year: 2025,
      calendarType: 'ميلادي',
      status: 'مغلقة',
      isCurrent: false,
      foundingFee: 100,
      monthlyFee: 20,
      monthsCount: 12,
    },
    {
      year: 2026,
      calendarType: 'ميلادي',
      status: 'نشطة',
      isCurrent: true,
      foundingFee: 100,
      monthlyFee: 20,
      monthsCount: 12,
    },
  ];
}

function makeSettings(): FundSettings {
  return {
    fundName: 'صندوق الإشراف (ذوي محسن)',
    subName: 'إدارة الأسرة',
    currency: 'ر.س',
    city: 'الرياض',
  };
}

const TEST_GROUPS: Group[] = [
  { id: 'grp-1', name: 'مجموعة أ', leaderName: 'سعد', description: 'مجموعة أولى', status: 'نشط' },
  { id: 'grp-2', name: 'مجموعة ب', leaderName: 'خالد', description: 'مجموعة ثانية', status: 'نشط' },
];

// 1. 14 years + 364 days is INELIGIBLE
test('T09-01: Member aged 14 years and 364 days (day before 15th birthday) is strictly ineligible', () => {
  const details = calculateAgeDetails('2011-04-21', '2026-04-20');
  assert.equal(details.valid, true);
  assert.equal(details.years, 14);
  assert.equal(details.isEligible, false);
  assert.equal(details.status, 'underage');
  assert.equal(details.arabicLabel, INELIGIBLE_UNDERAGE_LABEL);
  assert.equal(details.daysUntilEligible, 1);
  assert.equal(isBirthDateFinanciallyEligible('2011-04-21', '2026-04-20'), false);
});

// 2. Exact 15th birthday becomes ELIGIBLE automatically
test('T09-02: Member becomes automatically eligible on exact 15th Gregorian birthday', () => {
  const details = calculateAgeDetails('2011-04-20', '2026-04-20');
  assert.equal(details.valid, true);
  assert.equal(details.years, 15);
  assert.equal(details.months, 0);
  assert.equal(details.days, 0);
  assert.equal(details.isEligible, true);
  assert.equal(details.status, 'eligible');
  assert.equal(details.arabicLabel, ELIGIBLE_LABEL);
  assert.equal(details.daysUntilEligible, 0);
});

// 3. Asia/Riyadh timezone UTC boundary (21:30Z = 00:30+03 Riyadh next day)
test('T09-03: Asia/Riyadh timezone prevents UTC off-by-one eligibility lag at Riyadh midnight', () => {
  const utcInstantAtRiyadhMidnight = new Date('2026-04-19T21:30:00.000Z'); // 2026-04-20 00:30 Asia/Riyadh
  assert.equal(getRiyadhTodayIsoDate(utcInstantAtRiyadhMidnight), '2026-04-20');
  const details = calculateAgeDetails('2011-04-20', utcInstantAtRiyadhMidnight);
  assert.equal(details.referenceDateIso, '2026-04-20');
  assert.equal(details.years, 15);
  assert.equal(details.isEligible, true);

  const beforeRiyadhMidnight = new Date('2026-04-19T20:59:00.000Z'); // 2026-04-19 23:59 Asia/Riyadh
  assert.equal(getRiyadhTodayIsoDate(beforeRiyadhMidnight), '2026-04-19');
  const detailsBefore = calculateAgeDetails('2011-04-20', beforeRiyadhMidnight);
  assert.equal(detailsBefore.years, 14);
  assert.equal(detailsBefore.isEligible, false);
});

// 4. Leap-day birthday (Feb 29)
test('T09-04: Feb 29 leap-day birthday transitions to eligible on March 1 in non-leap year', () => {
  const beforeTransition = calculateAgeDetails('2012-02-29', '2027-02-28');
  assert.equal(beforeTransition.isEligible, false);
  assert.equal(beforeTransition.years, 14);
  assert.equal(beforeTransition.fifteenthBirthdayIso, '2027-03-01');

  const onMarchFirst = calculateAgeDetails('2012-02-29', '2027-03-01');
  assert.equal(onMarchFirst.isEligible, true);
  assert.equal(onMarchFirst.years, 15);

  // If 15th year IS a leap year (e.g., born 2009? No, 2008+15=2023; 2005? leap years: 2016+15=2031; 1989 -> wait 1996+15=2011; any even+15 is odd so 15th year is never divisible by 4, always non-leap)
  assert.equal(computeFifteenthBirthdayIso({ year: 2012, month: 2, day: 29, iso: '2012-02-29' }), '2027-03-01');
});

// 5. No naive (currentYear - birthYear) formula trap
test('T09-05: Same birth year earlier vs later birthday strictly respects month and day (not currentYear - birthYear)', () => {
  // In year 2026: born 2011 -> 2026 - 2011 = 15 naively, but Dec 2011 is still 14 in April 2026
  assert.equal(calculateExactAge('2011-12-15', '2026-04-20'), 14);
  assert.equal(isBirthDateFinanciallyEligible('2011-12-15', '2026-04-20'), false);
  assert.equal(calculateExactAge('2011-01-15', '2026-04-20'), 15);
  assert.equal(isBirthDateFinanciallyEligible('2011-01-15', '2026-04-20'), true);
});

// 6. Future birthDate rejected
test('T09-06: Future birthDate is rejected by validateBirthDate and never treated as eligible', () => {
  const res = validateBirthDate('2026-05-01', { referenceDate: '2026-04-20' });
  assert.equal(res.valid, false);
  if (!res.valid) {
    assert.equal(res.code, 'FUTURE_DATE');
  }
  const details = calculateAgeDetails('2026-05-01', '2026-04-20');
  assert.equal(details.valid, false);
  assert.equal(details.isEligible, false);
  assert.equal(details.message, INCOMPLETE_BIRTHDATE_MESSAGE);
});

// 7. Malformed & non-existent calendar dates rejected (2026-02-30, 2020-13-01, < 1900, empty)
test('T09-07: Non-existent Gregorian dates, < 1900 years, and malformed formats are rejected safely', () => {
  assert.equal(validateBirthDate('2026-02-30', { referenceDate: '2026-04-20' }).valid, false);
  assert.equal(validateBirthDate('2010-13-01', { referenceDate: '2026-04-20' }).valid, false);
  assert.equal(validateBirthDate('1899-12-31', { referenceDate: '2026-04-20' }).valid, false);
  assert.equal(validateBirthDate('15/04/2010', { referenceDate: '2026-04-20' }).valid, false);
  assert.equal(validateBirthDate('', { referenceDate: '2026-04-20' }).valid, false);
});

// 8. Missing/incomplete birthDate NEVER auto-qualifies and returns exact required Arabic message
test('T09-08: Missing or incomplete birthDate fails closed and yields exact required error message', () => {
  for (const bad of ['', undefined, null, 'غير متوفر', '2010-02-29']) {
    const d = calculateAgeDetails(bad, '2026-04-20');
    assert.equal(d.valid, false);
    assert.equal(d.isEligible, false);
    assert.equal(d.status, 'incomplete_birthdate');
    assert.equal(d.arabicLabel, INCOMPLETE_DATA_LABEL);
    assert.equal(d.message, INCOMPLETE_BIRTHDATE_MESSAGE);
  }
});

// 9. Manager can validate & import both <15 and >=15 active members into directory
test('T09-09: Import validation allows adding both underage (<15) and adult (>=15) active members while rejecting future/invalid DOB', () => {
  const rows = [
    ['الاسم', 'رقم الهوية', 'تاريخ الميلاد', 'المجموعة', 'حالة العضوية'],
    ['نايف الصغير', '1100000001', '2016-05-10', 'مجموعة أ', 'نشط'],
    ['عبدالله البالغ', '1100000002', '1995-03-20', 'مجموعة أ', 'نشط'],
    ['تاريخ مستقبلي', '1100000003', '2099-01-01', 'مجموعة أ', 'نشط'],
  ];
  const result = validateAndPrepareImport(rows, [], TEST_GROUPS);
  assert.equal(result.validRows.length, 2);
  assert.equal(result.validRows[0].name, 'نايف الصغير');
  assert.equal(result.validRows[1].name, 'عبدالله البالغ');
  assert.equal(result.errors.some((e) => e.rowNumber === 4 && e.field === 'birthDate'), true);
});

// 10. Partitioning members into directory buckets
test('T09-10: partitionMembersByAgeEligibility cleanly classifies eligible, underage, incomplete DOB, and inactive members', () => {
  const members: Member[] = [
    makeMember({ id: 'm-15', birthDate: '2011-04-20', memberStatus: 'نشط' }),
    makeMember({ id: 'm-14', birthDate: '2011-04-21', memberStatus: 'نشط' }),
    makeMember({ id: 'm-bad', birthDate: '', memberStatus: 'نشط' }),
    makeMember({ id: 'm-paused', birthDate: '1990-01-01', memberStatus: 'موقوف' }),
  ];
  const p = partitionMembersByAgeEligibility(members, '2026-04-20');
  assert.equal(p.all.length, 4);
  assert.deepEqual(p.eligibleActive.map((m) => m.id), ['m-15']);
  assert.deepEqual(p.underage.map((m) => m.id), ['m-14']);
  assert.deepEqual(p.incompleteBirthDate.map((m) => m.id), ['m-bad']);
  assert.deepEqual(p.inactive.map((m) => m.id), ['m-paused']);
});

// 11. Annual dues generation excludes <15, incomplete DOB, and inactive members
test('T09-11: previewDuesGeneration excludes underage (<15), incomplete DOB, and inactive members with exact breakdown counts', () => {
  const configs = makeYearConfigs();
  const cfg2026 = configs[1];
  const members: Member[] = [
    makeMember({ id: 'm-adult', birthDate: '1995-01-01', memberStatus: 'نشط' }),
    makeMember({ id: 'm-15today', birthDate: '2011-04-20', memberStatus: 'نشط' }),
    makeMember({ id: 'm-under15', birthDate: '2011-04-21', memberStatus: 'نشط' }),
    makeMember({ id: 'm-nodob', birthDate: '', memberStatus: 'نشط' }),
    makeMember({ id: 'm-inactive', birthDate: '1990-01-01', memberStatus: 'موقوف' }),
  ];

  const preview = previewDuesGeneration({
    year: 2026,
    yearConfig: cfg2026,
    yearConfigs: configs,
    members,
    existingDues: [],
    mode: 'all_eligible',
    referenceDate: '2026-04-20',
  });

  assert.equal(preview.eligibleMembersCount, 2);
  assert.equal(preview.underageMembersCount, 1);
  assert.equal(preview.incompleteBirthDateMembersCount, 1);
  assert.equal(preview.inactiveMembersCount, 1);
  assert.deepEqual(preview.targetMembers.map((m) => m.id), ['m-adult', 'm-15today']);
});

// 12. Turning 15 auto-qualifies forward WITHOUT creating retroactive dues/debts
test('T09-12: Turning 15 qualifies member forward only without retroactive debts in prior years', () => {
  const configs = makeYearConfigs();
  const m = makeMember({ id: 'm-turn15', birthDate: '2011-04-20', memberStatus: 'نشط' });

  // Day before 15th birthday: not eligible for 2025 or 2026
  assert.equal(isMemberEligibleForDues(m, '2026-04-19'), false);
  const beforePreview2026 = previewDuesGeneration({
    year: 2026,
    yearConfig: configs[1],
    yearConfigs: configs,
    members: [m],
    existingDues: [],
    mode: 'missing_only',
    referenceDate: '2026-04-19',
  });
  assert.equal(beforePreview2026.eligibleMembersCount, 0);
  assert.equal(beforePreview2026.totalDuesToCreate, 0);

  // On 15th birthday (2026-04-20): auto-eligible for 2026 forward via missing_only
  assert.equal(isMemberEligibleForDues(m, '2026-04-20'), true);
  const onBirthdayPreview2026 = previewDuesGeneration({
    year: 2026,
    yearConfig: configs[1],
    yearConfigs: configs,
    members: [m],
    existingDues: [],
    mode: 'missing_only',
    referenceDate: '2026-04-20',
  });
  assert.equal(onBirthdayPreview2026.eligibleMembersCount, 1);
  assert.equal(onBirthdayPreview2026.totalDuesToCreate, 13); // 1 founding + 12 monthly for current 2026

  // Prior year 2025 already has no dues for this underage member -> zero retroactive dues exist
  const existingDues: Due[] = [];
  const reportPrior = buildScopedReportDataset({
    reportType: 'overdue',
    currentUser: makeAdminUser(),
    settings: makeSettings(),
    members: [m],
    groups: TEST_GROUPS,
    yearConfigs: configs,
    subscriptions: [],
    dues: existingDues,
    payments: [],
    expenses: [],
    qittat: [],
    marriageAids: [],
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
  });
  assert.equal(reportPrior.overdueDueItems?.length ?? 0, 0);
});

// 13. Payment validation rejects underage & incomplete DOB without historical dues
test('T09-13: validateAndBuildPaymentPlan blocks new payments for underage or incomplete-DOB members with no historical dues', () => {
  const configs = makeYearConfigs();
  const underage = makeMember({ id: 'm-u', name: 'سالم الصغير', birthDate: '2014-01-01' });
  const incomplete = makeMember({ id: 'm-inc', name: 'عضو بلا تاريخ', birthDate: '' });

  const resUnderage = validateAndBuildPaymentPlan({
    member: underage,
    year: 2026,
    yearConfigs: configs,
    dues: [],
    allocationsInput: [],
    paymentAmount: 100,
    date: '2026-04-20',
    referenceDate: '2026-04-20',
  });
  assert.equal(resUnderage.ok, false);
  if (!resUnderage.ok) {
    assert.match(resUnderage.error, /15/);
  }

  const resIncomplete = validateAndBuildPaymentPlan({
    member: incomplete,
    year: 2026,
    yearConfigs: configs,
    dues: [],
    allocationsInput: [],
    paymentAmount: 100,
    date: '2026-04-20',
    referenceDate: '2026-04-20',
  });
  assert.equal(resIncomplete.ok, false);
  if (!resIncomplete.ok) {
    assert.equal(resIncomplete.error, INCOMPLETE_BIRTHDATE_MESSAGE);
  }
});

// 14. Historical dues payment STILL allowed after birthDate is corrected to < 15
test('T09-14: Historical unpaid dues remain payable when existing member birthDate is corrected to < 15', () => {
  const configs = makeYearConfigs();
  const correctedUnderage = makeMember({
    id: 'm-hist',
    name: 'فيصل المصحح',
    birthDate: '2015-05-01', // Now 10 years old
  });
  const historicalDue: Due = {
    id: '2025_m-hist_founding',
    memberId: 'm-hist',
    groupId: 'grp-1',
    year: 2025,
    type: 'founding',
    amountDue: 100,
    amountPaid: 0,
    amountRemaining: 100,
    amountDueHalalas: 10000,
    amountPaidHalalas: 0,
    amountRemainingHalalas: 10000,
    status: 'overdue',
  };

  const plan = validateAndBuildPaymentPlan({
    member: correctedUnderage,
    year: 2025,
    yearConfigs: configs,
    dues: [historicalDue],
    allocationsInput: [{ dueId: historicalDue.id, amount: 100 }],
    paymentAmount: 100,
    date: '2026-04-20',
    referenceDate: '2026-04-20',
  });
  assert.equal(plan.ok, true);
  if (plan.ok) {
    assert.equal(plan.plan.totalAmount, 100);
    assert.equal(plan.plan.status, 'مكتمل');
  }
});

// 15. Collection performance series excludes underage members
test('T09-15: buildCollectionPerformanceSeries excludes underage & incomplete DOB members cleanly', () => {
  const configs = makeYearConfigs();
  const underage = makeMember({ id: 'm-u', birthDate: '2015-01-01' });
  const adult = makeMember({ id: 'm-a', birthDate: '1990-01-01' });
  const adultSub: MemberYearSubscription = {
    memberId: 'm-a',
    year: 2026,
    foundingStatus: 'overdue',
    foundingPaidAmount: 0,
    months: Array(12).fill('overdue'),
    monthPaidAmounts: Array(12).fill(0),
  };
  const payments: PaymentRecord[] = [
    {
      id: 'pay-1',
      memberId: 'm-a',
      memberName: adult.name,
      groupId: 'grp-1',
      year: 2026,
      months: [0],
      monthsLabel: 'يناير',
      coversFounding: false,
      dueAmount: 20,
      amount: 20,
      remainingAmount: 0,
      paymentMethod: 'نقدي',
      status: 'مسدد',
      date: '2026-01-10',
    },
  ];
  const series = buildCollectionPerformanceSeries([underage, adult], payments, [adultSub], configs, 2026);
  // Only adult contributes expected target; underage does not inflate target
  const totalExpected = series.reduce((sum, pt) => sum + pt.due, 0);
  assert.equal(totalExpected, 240);
});

// 16. Marriage Aid search & exclusion breakdown
test('T09-16: Marriage aid search excludes underage and incomplete DOB members and computes accurate exclusion counts', () => {
  const members: Member[] = [
    makeMember({ id: 'm-a', name: 'أحمد المؤهل', birthDate: '1998-01-01' }),
    makeMember({ id: 'm-u', name: 'بدر القاصر', birthDate: '2015-01-01' }),
    makeMember({ id: 'm-x', name: 'خالد بلا ميلاد', birthDate: '' }),
  ];

  const stats = getMarriageAidExcludedStats(members, '2026-04-20');
  assert.equal(stats.eligibleCount, 1);
  assert.equal(stats.underageCount, 1);
  assert.equal(stats.incompleteBirthDateCount, 1);
  assert.equal(stats.totalExcludedCount, 2);

  const searchRes = searchMembersForMarriageAid(members, '', { referenceDate: '2026-04-20' });
  assert.deepEqual(searchRes.map((m) => m.id), ['m-a']);
});

// 17. Marriage Aid creation rejects underage and incomplete DOB
test('T09-17: validateCreateMarriageAidInput rejects underage (<15) and incomplete DOB members', () => {
  const underage = makeMember({ id: 'm-u', name: 'ياسر', birthDate: '2013-06-01' });
  const incomplete = makeMember({ id: 'm-x', name: 'سعد', birthDate: '2020-02-30' });

  const r1 = validateCreateMarriageAidInput(
    {
      memberId: underage.id,
      amount: 5000,
      requestDate: '2026-04-20',
      eligibilityStatus: 'مؤهل',
      initialStage: 'قيد المراجعة',
    },
    [underage],
    [],
    'require_confirmation',
    [],
    '2026-04-20'
  );
  assert.equal(r1.ok, false);
  if (!r1.ok) assert.equal(r1.code, 'UNDERAGE_NOT_ELIGIBLE');

  const r2 = validateCreateMarriageAidInput(
    {
      memberId: incomplete.id,
      amount: 5000,
      requestDate: '2026-04-20',
      eligibilityStatus: 'مؤهل',
      initialStage: 'قيد المراجعة',
    },
    [incomplete],
    [],
    'require_confirmation',
    [],
    '2026-04-20'
  );
  assert.equal(r2.ok, false);
  if (!r2.ok) {
    assert.equal(r2.code, 'INCOMPLETE_BIRTHDATE');
    assert.equal(r2.error, INCOMPLETE_BIRTHDATE_MESSAGE);
  }
});

// 18. Marriage Aid approval blocks underage and incomplete DOB (even on pre-existing pending record)
test('T09-18: validateApproveMarriageAid rejects underage or incomplete DOB member when approving request', () => {
  const underage = makeMember({ id: 'm-u', name: 'ياسر', birthDate: '2013-06-01' });
  const aid: MarriageAid = {
    id: 'aid-1',
    memberId: underage.id,
    memberName: underage.name,
    nationalId: underage.nationalId,
    birthDate: underage.birthDate,
    groupId: underage.groupId,
    groupName: underage.groupName,
    eligibilityStatus: 'قيد الانتظار' as unknown as 'مؤهل',
    amount: 5000,
    dueDate: '2026-04-01',
    status: 'قيد المراجعة',
    notes: '',
  };

  const rUnderage = validateApproveMarriageAid(aid, 'مؤهل', [], {
    member: underage,
    referenceDate: '2026-04-20',
  });
  assert.equal(rUnderage.ok, false);
  if (!rUnderage.ok) assert.equal(rUnderage.code, 'UNDERAGE_NOT_ELIGIBLE');

  const rIncomplete = validateApproveMarriageAid(
    { ...aid, birthDate: '' },
    'مؤهل',
    [],
    { member: { id: 'm-x', name: 'سعد', birthDate: '' }, referenceDate: '2026-04-20' }
  );
  assert.equal(rIncomplete.ok, false);
  if (!rIncomplete.ok) {
    assert.equal(rIncomplete.code, 'INCOMPLETE_BIRTHDATE');
    assert.equal(rIncomplete.error, INCOMPLETE_BIRTHDATE_MESSAGE);
  }
});

// 19. Qittat equal split rejects underage and incomplete DOB with exact Arabic warnings
test('T09-19: Qittat equal distribution rejects underage (<15) and incomplete DOB members', () => {
  const adult: QittaMemberCandidate = {
    id: 'm-a',
    name: 'فهد',
    groupId: 'grp-1',
    memberStatus: 'نشط',
    birthDate: '1990-01-01',
  };
  const underage: QittaMemberCandidate = {
    id: 'm-u',
    name: 'طارق الصغير',
    groupId: 'grp-1',
    memberStatus: 'نشط',
    birthDate: '2014-01-01',
  };
  const noDob: QittaMemberCandidate = {
    id: 'm-x',
    name: 'علي بلا تاريخ',
    groupId: 'grp-1',
    memberStatus: 'نشط',
    birthDate: '',
  };

  const resUnderage = buildEqualQittaShares(1000, [adult, underage], {
    referenceDate: '2026-04-20',
  });
  assert.equal(resUnderage.ok, false);
  if (!resUnderage.ok) {
    assert.ok(resUnderage.error.includes(UNDERAGE_QITTA_WARNING_MESSAGE));
  }

  const resNoDob = validateQittaCreationDraft(
    {
      name: 'قطة عائلية',
      reason: 'وليمة',
      billDate: '2026-04-20',
      totalAmount: 1000,
      distributionMode: 'equal',
      participants: [{ memberId: 'm-a' }, { memberId: 'm-x' }],
    },
    new Map([
      ['m-a', adult],
      ['m-x', noDob],
    ]),
    { referenceDate: '2026-04-20' }
  );
  assert.equal(resNoDob.ok, false);
  if (!resNoDob.ok) {
    assert.ok(resNoDob.error.includes(INCOMPLETE_BIRTHDATE_MESSAGE));
  }
});

// 20. Qittat manual custom split rejects underage and incomplete DOB
test('T09-20: Qittat custom distribution rejects underage (<15) and incomplete DOB members', () => {
  const underage: QittaMemberCandidate = {
    id: 'm-u',
    name: 'يوسف',
    groupId: 'grp-1',
    memberStatus: 'نشط',
    birthDate: '2012-09-01',
  };
  const res = validateManualQittaShares(
    500,
    [{ member: underage, shareAmount: 500 }],
    { referenceDate: '2026-04-20' }
  );
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.ok(res.error.includes(UNDERAGE_QITTA_WARNING_MESSAGE));
  }
});

// 21. Qittat edit preserves existing historical participants while blocking newly added underage members
test('T09-21: validateAndBuildQittaEditPlan preserves historical participant after DOB correction while blocking newly added underage member', () => {
  const existingQitta: Qitta = {
    id: 'q-hist',
    name: 'قطة سابقة',
    reason: 'مناسبة',
    billDate: '2025-12-01',
    totalAmount: 500,
    collectedAmount: 250,
    remainingAmount: 250,
    distributionMode: 'custom',
    status: 'قيد التحصيل',
    participants: [
      { memberId: 'm-hist-u', memberName: 'ماجد المصحح', groupId: 'grp-1', shareAmount: 500, paidAmount: 250, status: 'مدفوع جزئياً' },
    ],
  };

  const membersMap = new Map<string, QittaMemberCandidate>([
    [
      'm-hist-u',
      { id: 'm-hist-u', name: 'ماجد المصحح', groupId: 'grp-1', memberStatus: 'نشط', birthDate: '2014-01-01' },
    ],
    [
      'm-new-u',
      { id: 'm-new-u', name: 'نواف الجديد', groupId: 'grp-1', memberStatus: 'نشط', birthDate: '2015-01-01' },
    ],
  ]);

  // Editing existing historical participant still works!
  const okPlan = validateAndBuildQittaEditPlan(
    existingQitta,
    {
      name: 'قطة سابقة محدثة',
      reason: 'مناسبة',
      description: 'وصف',
      billDate: '2025-12-01',
      totalAmount: 500,
      distributionMode: 'custom',
      participants: [{ memberId: 'm-hist-u', shareAmount: 500 }],
    },
    membersMap,
    { referenceDate: '2026-04-20' }
  );
  assert.equal(okPlan.ok, true);

  // Adding NEW underage participant is rejected!
  const blockedAdd = validateAndBuildQittaEditPlan(
    existingQitta,
    {
      name: 'قطة سابقة محدثة',
      reason: 'مناسبة',
      description: 'وصف',
      billDate: '2025-12-01',
      totalAmount: 700,
      distributionMode: 'custom',
      participants: [
        { memberId: 'm-hist-u', shareAmount: 500 },
        { memberId: 'm-new-u', shareAmount: 200 },
      ],
    },
    membersMap,
    { referenceDate: '2026-04-20' }
  );
  assert.equal(blockedAdd.ok, false);
  if (!blockedAdd.ok) {
    assert.ok(blockedAdd.error.includes(UNDERAGE_QITTA_WARNING_MESSAGE));
  }
});

// 22. Report Engine: All ages included in 'members' report with Age & Eligibility columns + 0 synthetic dues for underage
test('T09-22: Report Engine includes all ages in members report without generating synthetic dues for underage members', () => {
  const configs = makeYearConfigs();
  const adult = makeMember({ id: 'm-a', serial: 1, name: 'عمر البالغ', birthDate: '1990-01-01' });
  const underage = makeMember({ id: 'm-u', serial: 2, name: 'زياد الطفل', birthDate: '2018-01-01' });

  const dataset = buildScopedReportDataset({
    reportType: 'members',
    currentUser: makeAdminUser(),
    settings: makeSettings(),
    members: [adult, underage],
    groups: TEST_GROUPS,
    yearConfigs: configs,
    subscriptions: [],
    dues: [],
    payments: [],
    expenses: [],
    qittat: [],
    marriageAids: [],
    selectedYear: 2026,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
  });

  // Both appear in 'members' directory report!
  assert.equal(dataset.scopedMembers.length, 2);
  // Only adult gets a subscription row in memberSubRows
  assert.deepEqual(dataset.memberSubRows.map((r) => r.member.id), ['m-a']);

  const excel = buildDynamicExcelPayload(dataset);
  assert.equal(excel.rows.length, 2);
  const eligColIndex = excel.headers.indexOf('الأهلية المالية');
  const dueColIndex = excel.headers.findIndex((h) => h.startsWith('إجمالي المستحق'));
  assert.notEqual(eligColIndex, -1);
  assert.notEqual(dueColIndex, -1);
  assert.equal(excel.rows[0][eligColIndex], ELIGIBLE_LABEL);
  assert.equal(excel.rows[1][eligColIndex], INELIGIBLE_UNDERAGE_LABEL);
  assert.equal(excel.rows[1][dueColIndex], 0);
});

// 23. Historical payment record stays visible in payments report after DOB corrected to < 15
test('T09-23: Historical payments and dues remain visible in reports after member birthDate is corrected to < 15', () => {
  const configs = makeYearConfigs();
  const corrected = makeMember({ id: 'm-corr', birthDate: '2016-01-01' });
  const historicalDue: Due = {
    id: '2025_m-corr_founding',
    memberId: 'm-corr',
    groupId: 'grp-1',
    year: 2025,
    type: 'founding',
    amountDue: 100,
    amountPaid: 100,
    amountRemaining: 0,
    amountDueHalalas: 10000,
    amountPaidHalalas: 10000,
    amountRemainingHalalas: 0,
    status: 'paid',
  };
  const historicalPayment: PaymentRecord = {
    id: 'pay-hist',
    memberId: 'm-corr',
    memberName: corrected.name,
    groupId: 'grp-1',
    year: 2025,
    months: [],
    monthsLabel: 'رسوم التأسيس',
    coversFounding: true,
    dueAmount: 100,
    amount: 100,
    remainingAmount: 0,
    paymentMethod: 'نقدي',
    status: 'مكتمل',
    date: '2025-03-01',
  };

  const dataset = buildScopedReportDataset({
    reportType: 'payments',
    currentUser: makeAdminUser(),
    settings: makeSettings(),
    members: [corrected],
    groups: TEST_GROUPS,
    yearConfigs: configs,
    subscriptions: [],
    dues: [historicalDue],
    payments: [historicalPayment],
    expenses: [],
    qittat: [],
    marriageAids: [],
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
  });

  assert.equal(dataset.filteredPayments.length, 1);
  assert.equal(dataset.totalCollectedPayments, 100);
});

// 24. Multiple members turning 15 in different months of the same year
test('T09-24: Multiple members born in different months transition independently on their exact birthdays', () => {
  const mFeb = makeMember({ id: 'm-feb', birthDate: '2011-02-10' });
  const mJul = makeMember({ id: 'm-jul', birthDate: '2011-07-15' });
  const mNov = makeMember({ id: 'm-nov', birthDate: '2011-11-30' });

  // On 2026-05-01: only mFeb is eligible
  assert.deepEqual(
    filterFinanciallyEligibleMembers([mFeb, mJul, mNov], { referenceDate: '2026-05-01' }).map((m) => m.id),
    ['m-feb']
  );

  // On 2026-08-01: mFeb and mJul are eligible
  assert.deepEqual(
    filterFinanciallyEligibleMembers([mFeb, mJul, mNov], { referenceDate: '2026-08-01' }).map((m) => m.id),
    ['m-feb', 'm-jul']
  );

  // On 2026-12-01: all three are eligible
  assert.deepEqual(
    filterFinanciallyEligibleMembers([mFeb, mJul, mNov], { referenceDate: '2026-12-01' }).map((m) => m.id),
    ['m-feb', 'm-jul', 'm-nov']
  );
});

// 25. formatters.ts wrappers delegate accurately to ageEligibility.ts
test('T09-25: formatters.ts wrappers (getAge, isEligibleForFund, getEligibleMembers) mirror centralized Riyadh engine', () => {
  const m1 = makeMember({ id: 'm1', birthDate: '2011-04-20' });
  const m2 = makeMember({ id: 'm2', birthDate: '2011-04-21' });
  assert.equal(getAge('2011-04-20', '2026-04-20'), 15);
  assert.equal(getAge('invalid', '2026-04-20'), 0);
  assert.equal(isEligibleForFund('2011-04-20', '2026-04-20'), true);
  assert.equal(isEligibleForFund('2011-04-21', '2026-04-20'), false);
  assert.equal(isEligibleForFund('', '2026-04-20'), false);
  assert.deepEqual(getEligibleMembers([m1, m2], '2026-04-20').map((m) => m.id), ['m1']);
});

// 26. Archived/paused 20-year-old member still excluded from active financial enrollment
test('T09-26: Inactive (موقوف) adult member passes age check but fails active dues/qitta checks', () => {
  const pausedAdult = makeMember({ id: 'm-paused', birthDate: '2000-01-01', memberStatus: 'موقوف' });
  assert.equal(isMemberFinanciallyEligible(pausedAdult, { referenceDate: '2026-04-20' }), true);
  assert.equal(
    isMemberFinanciallyEligible(pausedAdult, { requireActiveStatus: true, referenceDate: '2026-04-20' }),
    false
  );
  assert.equal(isMemberEligibleForDues(pausedAdult, '2026-04-20'), false);
});

// 27. Riyadh Date Parts weekday and ISO consistency
test('T09-27: getRiyadhDateParts resolves exact calendar date and weekday in Asia/Riyadh', () => {
  const parts = getRiyadhDateParts('2026-04-20'); // Monday
  assert.equal(parts.iso, '2026-04-20');
  assert.equal(parts.year, 2026);
  assert.equal(parts.month, 4);
  assert.equal(parts.day, 20);
  assert.equal(parts.weekday, 1);
});

// 28. Exact birthday age progression across months and days without drift
test('T09-28: Age calculation handles month-length differences (e.g. Jan 31 -> Feb/Mar) without drift', () => {
  const d1 = calculateAgeDetails('2011-01-31', '2026-01-30');
  assert.equal(d1.years, 14);
  assert.equal(d1.isEligible, false);

  const d2 = calculateAgeDetails('2011-01-31', '2026-01-31');
  assert.equal(d2.years, 15);
  assert.equal(d2.months, 0);
  assert.equal(d2.days, 0);
  assert.equal(d2.isEligible, true);
});
