import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import {
  CashTransaction,
  Due,
  Expense,
  FundSettings,
  Group,
  MarriageAid,
  MarriageAidDisbursement,
  Member,
  PaymentRecord,
  Qitta,
  QittaPayment,
  ReportType,
  SystemUser,
  YearConfig,
} from '../src/types';
import {
  calculateAgeDetails,
  UNDERAGE_QITTA_WARNING_MESSAGE,
  validateBirthDate,
} from '../src/utils/ageEligibility';
import {
  previewDuesGeneration,
  validateAndBuildPaymentPlan,
} from '../src/utils/financialYears';
import {
  validateQittaCreationDraft,
  validateQittaPaymentInput,
  applyQittaPaymentState,
  computeQittaStatus,
} from '../src/utils/qittat';
import {
  computeFundLiquidityHalalas,
  validateCreateMarriageAidInput,
} from '../src/utils/marriageAid';
import { computeUnifiedFundBalance } from '../src/utils/fundBalance';
import { computeDashboardAnalytics } from '../src/utils/dashboardAnalytics';
import {
  buildDynamicExcelPayload,
  buildScopedReportDataset,
  getAllowedReportTypes,
  getDefaultFieldIds,
} from '../src/utils/reportEngine';
import {
  buildReportWorkbookBytes,
  buildVectorArabicReportPdfBytes,
} from '../src/utils/exportReports';
import {
  canAccessPage,
  getDefaultLandingPage,
  sanitizePermissionsForRole,
} from '../src/services/rbac';
import {
  MAX_IMPORT_FILE_BYTES,
  validateImportFile,
} from '../src/services/memberImport';
import {
  createEncryptedBackupFile,
  MAX_BACKUP_TEXT_BYTES,
  verifyAndDecryptBackupText,
} from '../src/services/backup';
import { DEFAULT_FUND_SETTINGS, toHalalas } from '../src/utils/formatters';
import { unzipSync, strFromU8 } from 'fflate';

const REF_DATE = '2026-06-15';
const EXPORT_DIR = '/tmp/task12-exports';
fs.mkdirSync(EXPORT_DIR, { recursive: true });

const REGULAR_FONT_B64 = fs
  .readFileSync(path.resolve(process.cwd(), 'public/fonts/DejaVuSans.ttf'))
  .toString('base64');
const BOLD_FONT_B64 = fs
  .readFileSync(path.resolve(process.cwd(), 'public/fonts/DejaVuSans-Bold.ttf'))
  .toString('base64');

const ADMIN: SystemUser = {
  id: 'admin-1',
  name: 'مدير الصندوق',
  username: 'admin',
  role: 'مدير الصندوق',
  groupName: 'الكل',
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
    'cash-transactions',
    'reports',
    'users',
    'audit-logs',
    'settings',
  ],
  status: 'نشط',
  createdAt: '2025-01-01',
};

const GROUP_LEADER_1: SystemUser = {
  id: 'leader-1',
  name: 'رئيس المجموعة الأولى',
  username: 'leader1',
  role: 'رئيس المجموعة',
  groupId: 'g-1',
  groupName: 'مجموعة ذوي شاكر',
  permissions: ['dashboard', 'members', 'groups', 'subscriptions', 'payments', 'overdue', 'reports'],
  status: 'نشط',
  createdAt: '2025-01-02',
};

const QITTA_MANAGER: SystemUser = {
  id: 'qitta-mgr-1',
  name: 'مسؤول القطات',
  username: 'qitta',
  role: 'مسؤول القطات',
  groupName: '—',
  permissions: ['qittat'],
  status: 'نشط',
  createdAt: '2025-01-03',
};

const DISABLED_ADMIN: SystemUser = {
  ...ADMIN,
  id: 'admin-disabled',
  status: 'معطل',
};

const GROUPS: Group[] = [
  { id: 'g-1', name: 'مجموعة ذوي شاكر', leaderId: 'm-1', leaderName: 'عضو 1', description: 'المجموعة الأولى', createdAt: '2025-01-01', status: 'نشط' },
  { id: 'g-2', name: 'مجموعة ذوي سليمان', leaderId: 'm-11', leaderName: 'عضو 11', description: 'المجموعة الثانية', createdAt: '2025-01-01', status: 'نشط' },
];

const YEAR_CFG_2026: YearConfig = {
  year: 2026,
  foundingFee: 100,
  monthlyFee: 20,
  monthsCount: 12,
  status: 'نشطة',
  isCurrent: true,
  calendarType: 'ميلادي',
};

const YEAR_CONFIGS: YearConfig[] = [
  { year: 2025, foundingFee: 100, monthlyFee: 20, monthsCount: 12, status: 'مغلقة', isCurrent: false, calendarType: 'ميلادي' },
  YEAR_CFG_2026,
  { year: 2027, foundingFee: 100, monthlyFee: 20, monthsCount: 12, status: 'قادمة', isCurrent: false, calendarType: 'ميلادي' },
];

function build20EligibleMembers(): Member[] {
  const list: Member[] = [];
  for (let i = 1; i <= 20; i++) {
    const grp = i <= 10 ? GROUPS[0] : GROUPS[1];
    list.push({
      id: `m-${i}`,
      serial: i,
      name: `عضو مؤهل رقم ${i}`,
      nationalId: `10203040${String(i).padStart(2, '0')}`,
      birthDate: '1996-01-10', // 30 years old on 2026-06-15
      groupId: grp.id,
      groupName: grp.name,
      joinDate: '2025-01-10',
      createdAt: `2025-01-${String((i % 28) + 1).padStart(2, '0')}T08:00:00.000Z`,
      memberStatus: 'نشط',
      subscriptionStatus: 'متأخر',
    });
  }
  return list;
}

function buildDuesForMembers(members: Member[], cfg: YearConfig): Due[] {
  const dues: Due[] = [];
  for (const m of members) {
    dues.push({
      id: `${cfg.year}_${m.id}_founding`,
      memberId: m.id,
      memberName: m.name,
      groupId: m.groupId,
      groupName: m.groupName,
      year: cfg.year,
      type: 'founding',
      amountDue: cfg.foundingFee,
      amountPaid: 0,
      amountRemaining: cfg.foundingFee,
      amountDueHalalas: toHalalas(cfg.foundingFee),
      amountPaidHalalas: 0,
      amountRemainingHalalas: toHalalas(cfg.foundingFee),
      status: cfg.status === 'قادمة' ? 'upcoming' : 'overdue',
      createdAt: `${cfg.year}-01-01T00:00:00.000Z`,
    });
    for (let mo = 0; mo < cfg.monthsCount; mo++) {
      dues.push({
        id: `${cfg.year}_${m.id}_monthly_${mo}`,
        memberId: m.id,
        memberName: m.name,
        groupId: m.groupId,
        groupName: m.groupName,
        year: cfg.year,
        type: 'monthly',
        monthKey: mo,
        amountDue: cfg.monthlyFee,
        amountPaid: 0,
        amountRemaining: cfg.monthlyFee,
        amountDueHalalas: toHalalas(cfg.monthlyFee),
        amountPaidHalalas: 0,
        amountRemainingHalalas: toHalalas(cfg.monthlyFee),
        status: cfg.status === 'قادمة' ? 'upcoming' : 'overdue',
        createdAt: `${cfg.year}-01-01T00:00:00.000Z`,
      });
    }
  }
  return dues;
}

function applyPayment(
  dues: Due[],
  member: Member,
  year: number,
  amountSar: number,
  id: string,
  date: string
): { payment: PaymentRecord; cashTx: CashTransaction } {
  let remH = toHalalas(amountSar);
  for (const d of dues) {
    if (d.memberId !== member.id || d.year !== year || remH <= 0) continue;
    const availH = d.amountRemainingHalalas ?? toHalalas(d.amountRemaining);
    if (availH <= 0) continue;
    const takeH = Math.min(availH, remH);
    d.amountPaidHalalas = (d.amountPaidHalalas ?? 0) + takeH;
    d.amountRemainingHalalas = availH - takeH;
    d.amountPaid = d.amountPaidHalalas / 100;
    d.amountRemaining = d.amountRemainingHalalas / 100;
    d.status = d.amountRemainingHalalas === 0 ? 'paid' : 'partial';
    remH -= takeH;
  }
  assert.equal(remH, 0, `Expected full allocation of ${amountSar} SAR for ${member.id}`);

  const payment: PaymentRecord = {
    id,
    receiptNumber: `RCP-2026-${id}`,
    entryType: 'payment',
    isReversed: false,
    memberId: member.id,
    memberName: member.name,
    nationalId: member.nationalId,
    groupId: member.groupId,
    groupName: member.groupName,
    year,
    monthsLabel: 'تأسيس واشتراكات شهرية',
    dueAmount: amountSar,
    amount: amountSar,
    remainingAmount: 0,
    paymentMethod: 'تحويل بنكي',
    date,
    status: 'مكتمل',
    notes: '',
    cashTransactionId: `ct-${id}`,
    recordedByUid: ADMIN.id,
    recordedByName: ADMIN.name,
    createdAt: `${date}T09:00:00.000Z`,
  };

  const cashTx: CashTransaction = {
    id: `ct-${id}`,
    type: 'subscription_payment',
    direction: 'income',
    category: 'subscription',
    sourceType: 'subscription',
    sourceId: id,
    entryType: 'entry',
    amount: amountSar,
    amountHalalas: toHalalas(amountSar),
    date,
    year,
    memberId: member.id,
    memberName: member.name,
    groupId: member.groupId,
    groupName: member.groupName,
    description: `سداد اشتراكات ${member.name}`,
    idempotencyKey: `pay_${id}`,
    createdAt: `${date}T09:00:00.000Z`,
  };
  return { payment, cashTx };
}

test('T12-01. All 7 mandatory age boundary cases (10y, 14y, 14y364d, 15y today, 20y, missing, invalid/future)', () => {
  const c10 = calculateAgeDetails('2016-06-15', REF_DATE);
  assert.equal(c10.years, 10);
  assert.equal(c10.isEligible, false);
  assert.equal(c10.status, 'underage');

  const c14 = calculateAgeDetails('2012-06-15', REF_DATE);
  assert.equal(c14.years, 14);
  assert.equal(c14.isEligible, false);
  assert.equal(c14.status, 'underage');

  // 14 years and 364 days on 2026-06-15 -> born 2011-06-16 (turns 15 tomorrow!)
  const c14_364 = calculateAgeDetails('2011-06-16', REF_DATE);
  assert.equal(c14_364.years, 14);
  assert.equal(c14_364.isEligible, false);
  assert.equal(c14_364.status, 'underage');

  // Turns 15 TODAY on 2026-06-15 -> born 2011-06-15
  const c15_today = calculateAgeDetails('2011-06-15', REF_DATE);
  assert.equal(c15_today.years, 15);
  assert.equal(c15_today.isEligible, true);
  assert.equal(c15_today.status, 'eligible');

  const c20 = calculateAgeDetails('2006-06-15', REF_DATE);
  assert.equal(c20.years, 20);
  assert.equal(c20.isEligible, true);
  assert.equal(c20.status, 'eligible');

  const missing = calculateAgeDetails('', REF_DATE);
  assert.equal(missing.valid, false);
  assert.equal(missing.isEligible, false);
  assert.equal(missing.status, 'incomplete_birthdate');

  assert.equal(validateBirthDate('2028-01-01', REF_DATE).valid, false); // future
  assert.equal(validateBirthDate('2026-02-30', REF_DATE).valid, false); // invalid Gregorian
  assert.equal(UNDERAGE_QITTA_WARNING_MESSAGE, 'لا يمكن اختيار الأعضاء دون 15 عاماً');
});

test('T12-02. Exact Task 12 dues scenario: 20 eligible × (100 founding + 12×20 monthly = 340) = 6,800 SAR', () => {
  const members = build20EligibleMembers();
  // Add 1 underage (14y) to ensure auto-exclusion from dues generation
  const underage: Member = {
    id: 'm-minor',
    serial: 21,
    name: 'عضو دون السن',
    nationalId: '1099887766',
    birthDate: '2012-01-01',
    groupId: 'g-1',
    groupName: GROUPS[0].name,
    joinDate: '2026-01-01',
    memberStatus: 'نشط',
    subscriptionStatus: 'مسدد',
  };

  const preview = previewDuesGeneration({
    year: 2026,
    yearConfig: YEAR_CFG_2026,
    yearConfigs: YEAR_CONFIGS,
    members: [...members, underage],
    existingDues: [],
    mode: 'all_eligible',
    referenceDate: REF_DATE,
  });

  assert.equal(preview.eligibleMembersCount, 20);
  assert.equal(preview.underageMembersCount, 1);
  assert.equal(preview.totalDuesToCreate, 20 * 13); // 1 founding + 12 monthly each = 260 dues
  assert.equal(preview.expectedFoundingTotal, 2000); // 20 * 100
  assert.equal(preview.expectedMonthlyTotal, 4800); // 20 * 240
  assert.equal(preview.expectedGrandTotal, 6800); // 20 * (100 + 240) = 6,800 SAR
  assert.equal(preview.perMemberAnnualTotal, 340);

  // Re-running generation produces ZERO duplicates
  const createdDues = buildDuesForMembers(members, YEAR_CFG_2026);
  const rerun = previewDuesGeneration({
    year: 2026,
    yearConfig: YEAR_CFG_2026,
    yearConfigs: YEAR_CONFIGS,
    members: [...members, underage],
    existingDues: createdDues,
    mode: 'missing_only',
    referenceDate: REF_DATE,
  });
  assert.equal(rerun.totalDuesToCreate, 0);

  // Unpaid dues are NOT cash revenue
  const dash = computeDashboardAnalytics({
    currentUser: ADMIN,
    members: [...members, underage],
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues: createdDues,
    subscriptions: [],
    payments: [],
    expenses: [],
    cashTransactions: [],
    marriageAids: [],
    marriageAidDisbursements: [],
    filter: { mode: 'year', selectedYear: 2026 },
    referenceDate: REF_DATE,
  });
  assert.equal(dash.authorized, true);
  if (!dash.authorized) return;
  assert.equal(dash.duesStats.totalDue, 6800);
  assert.equal(dash.paymentsStats.periodCollected, 0);
  assert.equal(dash.balanceSummary?.currentBalance, 0);
});

test('T12-03. Exact Task 12 financial reconciliation: 5,000 income − 1,200 general − 2,000 marriage aid = 1,800 SAR across ALL screens + Qitta isolation', () => {
  const members = build20EligibleMembers();
  const dues = buildDuesForMembers(members, YEAR_CFG_2026);
  const payments: PaymentRecord[] = [];
  const cashTransactions: CashTransaction[] = [];

  // 14 members pay full 340 SAR = 4,760 SAR + 1 member pays partial 240 SAR = 5,000 SAR total!
  for (let i = 0; i < 14; i++) {
    const r = applyPayment(dues, members[i], 2026, 340, `full-${i + 1}`, '2026-02-10');
    payments.push(r.payment);
    cashTransactions.push(r.cashTx);
  }
  const part = applyPayment(dues, members[14], 2026, 240, 'part-15', '2026-03-05');
  payments.push(part.payment);
  cashTransactions.push(part.cashTx);

  // Overpayment prevention check on member 15 (remaining = 100 SAR)
  const overpayAttempt = validateAndBuildPaymentPlan({
    member: members[14],
    year: 2026,
    yearConfigs: YEAR_CONFIGS,
    dues,
    allocationsInput: [
      { dueId: `2026_${members[14].id}_monthly_11`, amount: 150 },
    ],
    paymentAmount: 150,
    referenceDate: REF_DATE,
  });
  assert.equal(overpayAttempt.ok, false);

  const expenses: Expense[] = [
    {
      id: 'exp-1',
      operationNumber: 'EXP-2026-001',
      title: 'مصروفات اجتماع سنوي',
      category: 'تشغيلية',
      amount: 1200,
      date: '2026-03-15',
      year: 2026,
      status: 'نشط',
      isReversed: false,
      beneficiary: 'قاعة الاجتماعات',
      notes: '',
      paymentMethod: 'تحويل بنكي',
    } as Expense,
  ];
  cashTransactions.push({
    id: 'ct-exp-1',
    type: 'expense',
    direction: 'expense',
    category: 'general_expense',
    sourceType: 'general_expense',
    sourceId: 'exp-1',
    entryType: 'entry',
    amount: 1200,
    amountHalalas: toHalalas(1200),
    date: '2026-03-15',
    year: 2026,
    description: 'مصروفات اجتماع سنوي',
    idempotencyKey: 'exp_exp-1',
    createdAt: '2026-03-15T10:00:00.000Z',
  });

  const marriageAids: MarriageAid[] = [
    {
      id: 'ma-1',
      requestNumber: 'MA-2026-001',
      memberId: members[0].id,
      memberName: members[0].name,
      nationalId: members[0].nationalId,
      birthDate: members[0].birthDate,
      groupId: members[0].groupId,
      groupName: members[0].groupName,
      amount: 2000,
      disbursedAmount: 2000,
      status: 'صُرفت بالكامل',
      dueDate: '2026-04-01',
      disbursementDate: '2026-04-02',
      notes: '',
    } as MarriageAid,
    // Approved but NOT disbursed: MUST NOT reduce cash balance!
    {
      id: 'ma-2',
      requestNumber: 'MA-2026-002',
      memberId: members[1].id,
      memberName: members[1].name,
      nationalId: members[1].nationalId,
      birthDate: members[1].birthDate,
      groupId: members[1].groupId,
      groupName: members[1].groupName,
      amount: 4000,
      disbursedAmount: 0,
      status: 'معتمدة ولم تصرف',
      dueDate: '2026-05-01',
      disbursementDate: '—',
      notes: '',
    } as MarriageAid,
  ];
  const marriageAidDisbursements: MarriageAidDisbursement[] = [
    {
      id: 'mad-1',
      aidId: 'ma-1',
      voucherNumber: 'VCH-2026-001',
      entryType: 'disbursement',
      isReversed: false,
      memberId: members[0].id,
      memberNameSnapshot: members[0].name,
      groupIdSnapshot: members[0].groupId,
      groupNameSnapshot: members[0].groupName,
      amount: 2000,
      amountHalalas: toHalalas(2000),
      disbursementDate: '2026-04-02',
      paymentMethod: 'تحويل بنكي',
      notes: '',
    } as MarriageAidDisbursement,
  ];
  cashTransactions.push({
    id: 'ct-mad-1',
    type: 'marriage_aid',
    direction: 'expense',
    category: 'marriage_aid',
    sourceType: 'marriage_aid',
    sourceId: 'mad-1',
    entryType: 'entry',
    amount: 2000,
    amountHalalas: toHalalas(2000),
    date: '2026-04-02',
    year: 2026,
    description: 'صرف معونة زواج VCH-2026-001',
    idempotencyKey: 'mad_mad-1',
    createdAt: '2026-04-02T10:00:00.000Z',
  });

  // Inject an isolated Qitta cash row (MUST NEVER affect general fund balance)
  cashTransactions.push({
    id: 'ct-qitta-iso',
    type: 'qitta_payment',
    direction: 'income',
    category: 'qitta',
    sourceType: 'qitta',
    sourceId: 'q-1',
    entryType: 'entry',
    amount: 950,
    amountHalalas: toHalalas(950),
    date: '2026-04-10',
    year: 2026,
    description: 'قطة معزولة',
    idempotencyKey: 'q_iso_1',
    createdAt: '2026-04-10T10:00:00.000Z',
  });

  // 1) Unified Fund Balance (used by CashTransactionsPage & ExpensesPage)
  const unified = computeUnifiedFundBalance({
    payments,
    expenses,
    cashTransactions,
    marriageAids,
    marriageAidDisbursements,
    selectedYear: 2026,
  });
  // 2) Marriage Aid Liquidity Helper (used by MarriageAidPage)
  const liquidity = computeFundLiquidityHalalas(payments, expenses, cashTransactions, {
    marriageAids,
    marriageAidDisbursements,
  });
  // 3) Dashboard Analytics Engine (used by DashboardPage)
  const dash = computeDashboardAnalytics({
    currentUser: ADMIN,
    members,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues,
    subscriptions: [],
    payments,
    expenses,
    cashTransactions,
    marriageAids,
    marriageAidDisbursements,
    filter: { mode: 'year', selectedYear: 2026 },
    referenceDate: REF_DATE,
  });

  assert.equal(unified.currentBalance, 1800);
  assert.equal(liquidity.netBalance, 1800);
  assert.equal(dash.authorized, true);
  if (dash.authorized) {
    assert.equal(dash.balanceSummary?.currentBalance, 1800);
    assert.equal(dash.paymentsStats.periodCollected, 5000);
    assert.equal(dash.expensesStats?.periodGeneralExpenses, 1200);
    assert.equal(dash.expensesStats?.periodMarriageAidDisbursed, 2000);
    assert.equal(dash.expensesStats?.periodTotalActualExpenses, 3200);
    assert.equal(dash.expensesStats?.approvedUndisbursedMarriageAid, 4000);
    assert.equal(dash.duesStats.totalUnpaidRemaining, 1800); // 6800 - 5000
    assert.equal(dash.paymentsStats.fullyPaidMembersCount, 14);
    assert.equal(dash.paymentsStats.partialPaidMembersCount, 1);
    assert.equal(dash.paymentsStats.unpaidOverdueMembersCount, 5);
  }

  // Repeat Marriage Aid policy: member 1 already received ma-1 -> requires admin confirmation + reason (NOT hard blocked!)
  const repeatWithoutConfirm = validateCreateMarriageAidInput(
    {
      memberId: members[0].id,
      amount: 1500,
      requestDate: '2026-06-15',
      eligibilityStatus: 'مؤهل',
      initialStage: 'قيد المراجعة',
      notes: 'طلب إضافي',
    },
    members,
    marriageAids,
    'require_confirmation',
    marriageAidDisbursements,
    REF_DATE
  );
  assert.equal(repeatWithoutConfirm.ok, false);

  const repeatWithConfirm = validateCreateMarriageAidInput(
    {
      memberId: members[0].id,
      amount: 1500,
      requestDate: '2026-06-15',
      eligibilityStatus: 'مؤهل',
      initialStage: 'قيد المراجعة',
      notes: 'طلب إضافي موثق',
      repeatAidAcknowledged: true,
      repeatAidJustification: 'موافقة مدير الصندوق بناءً على قرار الأسرة الموثق',
    },
    members,
    marriageAids,
    'require_confirmation',
    marriageAidDisbursements,
    REF_DATE
  );
  assert.equal(repeatWithConfirm.ok, true);
});

test('T12-04. Qittat end-to-end: underage blocked with exact message, equal/manual split, partial->full completion', () => {
  const members = build20EligibleMembers();
  const minor: Member = {
    id: 'm-minor',
    serial: 21,
    name: 'صغير السن',
    nationalId: '1055443322',
    birthDate: '2014-05-01',
    groupId: 'g-1',
    groupName: GROUPS[0].name,
    joinDate: '2026-01-01',
    memberStatus: 'نشط',
    subscriptionStatus: 'مسدد',
  };
  const map = new Map(
    [...members.slice(0, 3), minor].map((m) => [
      m.id,
      { id: m.id, name: m.name, groupId: m.groupId, groupName: m.groupName, birthDate: m.birthDate, memberStatus: m.memberStatus },
    ])
  );

  // Underage member blocked at logic layer
  const badDraft = validateQittaCreationDraft(
    {
      name: 'قطة مناسبة',
      reason: 'ضيافة',
      totalAmount: 300,
      billDate: '2026-06-01',
      distributionMode: 'equal',
      participants: [{ memberId: members[0].id }, { memberId: minor.id }],
    },
    map,
    { referenceDate: REF_DATE }
  );
  assert.equal(badDraft.ok, false);
  if (!badDraft.ok) {
    assert.ok(badDraft.error.includes('15'));
  }

  // Valid equal split (300 / 2 = 150 each)
  const goodDraft = validateQittaCreationDraft(
    {
      name: 'قطة مناسبة عائلية',
      reason: 'ضيافة',
      totalAmount: 300,
      billDate: '2026-06-01',
      distributionMode: 'equal',
      participants: [{ memberId: members[0].id }, { memberId: members[1].id }],
    },
    map,
    { referenceDate: REF_DATE }
  );
  assert.equal(goodDraft.ok, true);
  if (!goodDraft.ok) return;

  let qitta: Qitta = {
    id: 'q-100',
    ...goodDraft.qittaInput,
  };

  // Partial payment 50 -> remaining 100 for m-1
  const v1 = validateQittaPaymentInput(qitta, members[0].id, 50, '2026-06-02');
  assert.equal(v1.ok, true);
  qitta = applyQittaPaymentState(qitta, members[0].id, 50, '2026-06-02');
  assert.equal(qitta.collectedAmount, 50);
  assert.equal(qitta.remainingAmount, 250);
  assert.equal(computeQittaStatus(qitta.participants, qitta.status), 'قيد التحصيل');

  // Overpay attempt rejected (101 > 100 remaining)
  assert.equal(validateQittaPaymentInput(qitta, members[0].id, 101, '2026-06-02').ok, false);

  // Finish m-1 (100) + m-2 (150) -> completed!
  qitta = applyQittaPaymentState(qitta, members[0].id, 100, '2026-06-03');
  qitta = applyQittaPaymentState(qitta, members[1].id, 150, '2026-06-04');
  assert.equal(qitta.collectedAmount, 300);
  assert.equal(qitta.remainingAmount, 0);
  assert.equal(qitta.status, 'مكتملة السداد');
});

test('T12-05. RBAC enforcement across Admin, Group Leader, Qitta Manager, and Disabled user', () => {
  // Disabled account cannot access ANY page
  assert.equal(canAccessPage(DISABLED_ADMIN, 'dashboard'), false);
  assert.equal(canAccessPage(DISABLED_ADMIN, 'settings'), false);

  // Qitta manager strictly confined to single page 'qittat'
  assert.equal(getDefaultLandingPage(QITTA_MANAGER), 'qittat');
  const qPerms = sanitizePermissionsForRole('مسؤول القطات', ADMIN.permissions);
  assert.deepEqual(qPerms, ['qittat']);
  for (const p of ADMIN.permissions) {
    assert.equal(canAccessPage(QITTA_MANAGER, p), p === 'qittat');
  }

  // Group Leader cannot access admin-only pages or admin-only report types
  for (const forbidden of ['qittat', 'marriage-aid', 'expenses', 'cash-transactions', 'users', 'audit-logs', 'settings'] as const) {
    assert.equal(canAccessPage(GROUP_LEADER_1, forbidden), false);
  }
  const leaderReports = getAllowedReportTypes(GROUP_LEADER_1).map((r) => r.id);
  assert.equal(leaderReports.includes('expenses'), false);
  assert.equal(leaderReports.includes('marriage-aid'), false);
  assert.equal(leaderReports.includes('cash-transactions'), false);
  assert.equal(leaderReports.includes('qittat'), false);
});

test('T12-06. Security PoC Verification: import bounds, backup bounds, formula injection, prototype keys, zero mockData imports', async () => {
  // 1) Import file validation blocks invalid extension, empty file, oversized file (>5 MB)
  const badExt = { name: 'payload.exe', size: 1024 } as File;
  assert.equal(validateImportFile(badExt).valid, false);
  const emptyFile = { name: 'empty.xlsx', size: 0 } as File;
  assert.equal(validateImportFile(emptyFile).valid, false);
  const hugeFile = { name: 'huge.xlsx', size: MAX_IMPORT_FILE_BYTES + 1 } as File;
  assert.equal(validateImportFile(hugeFile).valid, false);
  const okFile = { name: 'members.xlsx', size: 4096 } as File;
  assert.equal(validateImportFile(okFile).valid, true);

  // 2) Backup text size limit (>25 MB rejected before JSON.parse / decompressSync)
  const oversizedBackup = 'x'.repeat(MAX_BACKUP_TEXT_BYTES + 1);
  await assert.rejects(
    () => verifyAndDecryptBackupText(oversizedBackup, 'StrongPass!2026'),
    /الحد الأقصى/
  );

  // 3) Encrypted backup enforces RBAC, rejects wrong password, and round-trips cleanly via isolated in-memory adapter
  const memAdapter = {
    async listCollection(col: string) {
      if (col === 'groups') return [{ id: 'g-1', name: 'مجموعة اختبار' }];
      return [];
    },
    async commitOperationsChunked() {
      // no-op for read-only export test
    },
  };
  await assert.rejects(
    () =>
      createEncryptedBackupFile('صندوق الإشراف', 'supervision-fund', 'SecretPass#99', {
        adapter: memAdapter as any,
        recordAudit: false,
        actor: GROUP_LEADER_1,
      }),
    /صلاحية|مدير|غير مصرح/
  );
  const { uint8Bytes } = await createEncryptedBackupFile(
    'صندوق الإشراف',
    'supervision-fund',
    'SecretPass#99',
    {
      adapter: memAdapter as any,
      recordAudit: false,
      actor: ADMIN,
    }
  );
  const sfbText = new TextDecoder().decode(uint8Bytes);
  await assert.rejects(() => verifyAndDecryptBackupText(sfbText, 'WrongPass#00'), /كلمة المرور/);
  const verified = await verifyAndDecryptBackupText(sfbText, 'SecretPass#99');
  assert.equal(verified.collections.groups.length, 1);
  assert.equal(Object.getPrototypeOf(verified.collections), null);

  // 4) Excel formula injection neutralization including leading tab/CR/LF
  const xlBytes = buildReportWorkbookBytes({
    sheetName: 'أمن',
    title: 'اختبار التعقيم',
    metaLines: ['صندوق الإشراف'],
    summaryRows: [],
    headers: ['الاسم', 'ملاحظة', 'المبلغ'],
    rows: [
      ['=CMD|"/C calc"!A0', '\t=HYPERLINK("https://evil.example")', 100],
      ['@SUM(1,2)', '\r\n+2+3', 200],
      ['-2+3', '—', 300],
    ],
    columnTypes: ['text', 'text', 'currency'],
  });
  const wbRead = XLSX.read(xlBytes, { type: 'array' });
  const wsRead = wbRead.Sheets[wbRead.SheetNames[0]];
  const allRows = XLSX.utils.sheet_to_json(wsRead, { header: 1, raw: true }) as any[][];
  const dataRow1 = allRows.find((r) => typeof r[0] === 'string' && r[0].includes('CMD'));
  assert.ok(dataRow1, 'Expected sanitized formula row');
  assert.equal(String(dataRow1[0]).startsWith("'="), true);
  assert.equal(String(dataRow1[1]).startsWith("'\t="), true);

  // 5) Zero production imports of src/data/mockData.ts
  const srcFiles: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name) && !full.endsWith('mockData.ts')) srcFiles.push(full);
    }
  };
  walk(path.resolve(process.cwd(), 'src'));
  for (const f of srcFiles) {
    const content = fs.readFileSync(f, 'utf8');
    assert.equal(
      /from\s+['"][^'"]*mockData['"]|import\(['"][^'"]*mockData['"]\)/.test(content),
      false,
      `Found production import of mockData in ${f}`
    );
  }
});

test('T12-07. REAL PDF & XLSX file generation, disk save, and programmatic re-open across all 9 core report modules', () => {
  const members = build20EligibleMembers();
  const dues = buildDuesForMembers(members, YEAR_CFG_2026);
  const { payment, cashTx } = applyPayment(dues, members[0], 2026, 340, 'r-1', '2026-02-15');
  const expenses: Expense[] = [
    {
      id: 'exp-r1',
      operationNumber: 'EXP-01',
      title: 'قرطاسية ومطبوعات',
      category: 'إدارية',
      amount: 1200,
      date: '2026-03-01',
      year: 2026,
      status: 'نشط',
      isReversed: false,
      beneficiary: 'مكتبة',
      notes: '',
      paymentMethod: 'تحويل بنكي',
    } as Expense,
  ];
  const marriageAids: MarriageAid[] = [
    {
      id: 'ma-r1',
      requestNumber: 'MA-01',
      memberId: members[0].id,
      memberName: members[0].name,
      nationalId: members[0].nationalId,
      birthDate: members[0].birthDate,
      groupId: members[0].groupId,
      groupName: members[0].groupName,
      amount: 2000,
      disbursedAmount: 2000,
      status: 'صُرفت بالكامل',
      dueDate: '2026-04-01',
      disbursementDate: '2026-04-02',
      notes: '',
    } as MarriageAid,
  ];
  const qittat: Qitta[] = [
    {
      id: 'q-r1',
      name: 'قطة عيد الفطر',
      reason: 'ضيافة',
      description: '',
      createdAt: '2026-03-20',
      totalAmount: 700,
      collectedAmount: 350,
      remainingAmount: 350,
      status: 'قيد التحصيل',
      participants: [
        { memberId: members[0].id, memberName: members[0].name, shareAmount: 350, paidAmount: 350, status: 'مسدد بالكامل', groupId: 'g-1' },
        { memberId: members[1].id, memberName: members[1].name, shareAmount: 350, paidAmount: 0, status: 'غير مسدد', groupId: 'g-1' },
      ],
    },
  ];
  const qittaPayments: QittaPayment[] = [];
  const settings: FundSettings = { ...DEFAULT_FUND_SETTINGS };

  const reportTypes: ReportType[] = [
    'comprehensive',
    'members',
    'member-statement',
    'groups',
    'annual-subs',
    'monthly-subs',
    'payments',
    'overdue',
    'qittat',
    'marriage-aid',
    'expenses',
    'cash-transactions',
  ];

  // Regression guard: empty headers array must NOT crash PDF generation
  const emptyHeadersPdf = buildVectorArabicReportPdfBytes({
    filename: 'empty-headers.pdf',
    title: 'تقرير بدون أعمدة',
    subtitle: 'اختبار حماية',
    metaLines: [],
    summaryRows: [],
    headers: [],
    rows: [],
    fonts: { regularBase64: REGULAR_FONT_B64, boldBase64: BOLD_FONT_B64 },
  });
  assert.equal(Buffer.from(emptyHeadersPdf.bytes.subarray(0, 5)).toString('ascii'), '%PDF-');

  const results: Array<{ type: string; xlsxBytes: number; pdfBytes: number; pages: number; rtl: boolean }> = [];

  for (const rt of reportTypes) {
    const dataset = buildScopedReportDataset({
      reportType: rt,
      currentUser: ADMIN,
      settings,
      members,
      groups: GROUPS,
      yearConfigs: YEAR_CONFIGS,
      dues,
      subscriptions: [],
      payments: [payment],
      expenses,
      cashTransactions: [cashTx],
      qittat,
      qittaPayments,
      marriageAids,
      marriageAidDisbursements: [],
      selectedFieldIds: getDefaultFieldIds(rt, false),
      filters: {
        selectedYear: 2026,
        groupId: 'all',
        memberId: rt === 'member-statement' ? members[0].id : 'all',
        status: 'all',
        operationType: 'all',
        expenseCategory: 'all',
        qittaId: 'all',
        dueType: 'all',
        cashDirection: 'all',
        cashCategory: 'all',
        fromDate: '',
        toDate: '',
      },
    });

    const payload = buildDynamicExcelPayload(dataset);

    // 1) Write REAL .xlsx file and re-open it + verify RTL XML attribute
    const xlsxBytes = buildReportWorkbookBytes({
      sheetName: payload.sheetName,
      title: payload.title,
      metaLines: payload.metaLines,
      summaryRows: payload.summaryRows,
      headers: payload.headers,
      rows: payload.rows,
      totalsRow: payload.totalsRow,
      columnTypes: payload.columnTypes,
      extraSheets: payload.extraSheets,
    });
    const xlsxPath = path.join(EXPORT_DIR, `report-${rt}.xlsx`);
    fs.writeFileSync(xlsxPath, xlsxBytes);
    const savedXlsx = fs.readFileSync(xlsxPath);
    assert.equal(savedXlsx[0], 0x50); // 'P' (ZIP header)
    assert.equal(savedXlsx[1], 0x4b); // 'K'
    const wb = XLSX.read(savedXlsx, { type: 'buffer' });
    assert.ok(wb.SheetNames.length >= 1, `${rt} xlsx must have at least 1 sheet`);
    const zipEntries = unzipSync(new Uint8Array(savedXlsx));
    const sheet1Xml = strFromU8(zipEntries['xl/worksheets/sheet1.xml']);
    const isRtl = sheet1Xml.includes('rightToLeft="1"');
    assert.equal(isRtl, true, `${rt} xlsx sheet1 must set rightToLeft="1"`);

    // 2) Write REAL .pdf file with embedded DejaVuSans Arabic font and verify header & font
    const pdfRes = buildVectorArabicReportPdfBytes({
      filename: `report-${rt}.pdf`,
      title: payload.title,
      subtitle: `${settings.fundName} (${settings.subName})`,
      metaLines: payload.metaLines,
      summaryRows: payload.summaryRows,
      headers: payload.headers,
      rows: payload.rows,
      totalsRow: payload.totalsRow,
      extraSheets: payload.extraSheets,
      currency: settings.currency,
      issuerName: ADMIN.name,
      fonts: { regularBase64: REGULAR_FONT_B64, boldBase64: BOLD_FONT_B64 },
    });
    const pdfPath = path.join(EXPORT_DIR, `report-${rt}.pdf`);
    fs.writeFileSync(pdfPath, pdfRes.bytes);
    const savedPdf = fs.readFileSync(pdfPath);
    const pdfHeader = savedPdf.subarray(0, 5).toString('ascii');
    assert.equal(pdfHeader, '%PDF-', `${rt} pdf must start with %PDF-`);
    assert.ok(savedPdf.toString('latin1').includes('DejaVuSans'), `${rt} pdf must embed DejaVuSans Unicode font`);
    assert.ok(pdfRes.pageCount >= 1);

    results.push({
      type: rt,
      xlsxBytes: savedXlsx.byteLength,
      pdfBytes: savedPdf.byteLength,
      pages: pdfRes.pageCount,
      rtl: isRtl,
    });
  }

  console.log('TASK12_REAL_EXPORTS_SUMMARY:', JSON.stringify(results));
  assert.equal(results.length, 12);
});
