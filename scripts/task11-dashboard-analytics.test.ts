import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  AuditLog,
  CashTransaction,
  Due,
  Expense,
  Group,
  MarriageAid,
  MarriageAidDisbursement,
  Member,
  PaymentRecord,
  Qitta,
  QittaPayment,
  SystemUser,
  YearConfig,
} from '../src/types';
import { computeDashboardAnalytics } from '../src/utils/dashboardAnalytics';
import { computeUnifiedFundBalance } from '../src/utils/fundBalance';
import { computeFundLiquidityHalalas } from '../src/utils/marriageAid';
import { canAccessPage, getDefaultLandingPage, sanitizePermissionsForRole } from '../src/services/rbac';
import { toHalalas } from '../src/utils/formatters';

const REF_DATE = '2026-06-15';

const ADMIN_USER: SystemUser = {
  id: 'admin-uid-1',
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

const GROUP_LEADER_A: SystemUser = {
  id: 'leader-uid-a',
  name: 'رئيس المجموعة الأولى',
  username: 'leader_a',
  role: 'رئيس المجموعة',
  groupId: 'grp-a',
  groupName: 'مجموعة الفرع الأول',
  permissions: ['dashboard', 'members', 'groups', 'subscriptions', 'payments', 'overdue', 'reports'],
  status: 'نشط',
  createdAt: '2025-01-02',
};

const QITTA_MANAGER: SystemUser = {
  id: 'qitta-uid-1',
  name: 'مسؤول القطات',
  username: 'qitta_mgr',
  role: 'مسؤول القطات',
  groupName: '—',
  permissions: ['qittat'],
  status: 'نشط',
  createdAt: '2025-01-03',
};

const GROUPS: Group[] = [
  { id: 'grp-a', name: 'مجموعة الفرع الأول', leaderId: 'm-1', leaderName: 'رئيس أ', description: '', createdAt: '2025-01-01', status: 'نشط' },
  { id: 'grp-b', name: 'مجموعة الفرع الثاني', leaderId: 'm-11', leaderName: 'رئيس ب', description: '', createdAt: '2025-01-01', status: 'نشط' },
];

const YEAR_CONFIGS: YearConfig[] = [
  { year: 2025, foundingFee: 100, monthlyFee: 25, monthsCount: 12, status: 'مغلقة', isCurrent: false, calendarType: 'ميلادي' },
  { year: 2026, foundingFee: 100, monthlyFee: 25, monthsCount: 12, status: 'نشطة', isCurrent: true, calendarType: 'ميلادي' },
  { year: 2027, foundingFee: 100, monthlyFee: 25, monthsCount: 12, status: 'قادمة', isCurrent: false, calendarType: 'ميلادي' },
];

/**
 * Helper building the EXACT Task 11 baseline fixture:
 * - 20 members total (10 in grp-a, 10 in grp-b):
 *   - 16 financially eligible (15+ years on 2026-06-15): 8 in grp-a, 8 in grp-b
 *   - 4 underage (< 15 years on 2026-06-15): 2 in grp-a, 2 in grp-b
 * - 2026 dues totaling EXACTLY 6,800 SAR (16 eligible * 425 SAR = 6,800 SAR):
 *   - Per eligible member: 125 SAR founding + 300 SAR monthly (12 * 25 SAR) = 425 SAR
 *   - Total founding due = 2,000 SAR, total monthly due = 4,800 SAR -> Grand total = 6,800 SAR
 *   - Underage members receive ZERO dues
 */
function buildTask11Dataset() {
  const members: Member[] = [];
  let serial = 1;

  // 8 eligible + 2 underage in grp-a, 8 eligible + 2 underage in grp-b
  for (const grp of GROUPS) {
    for (let i = 1; i <= 8; i++) {
      members.push({
        id: `m-${grp.id}-e${i}`,
        serial: serial++,
        name: `عضو مؤهل ${grp.id === 'grp-a' ? 'أ' : 'ب'}-${i}`,
        nationalId: `10000000${String(serial).padStart(2, '0')}`,
        birthDate: '1995-03-10', // 31 years on 2026-06-15 -> eligible
        groupId: grp.id,
        groupName: grp.name,
        joinDate: `2026-01-${String(i).padStart(2, '0')}`,
        createdAt: `2026-01-${String(i).padStart(2, '0')}T10:00:00.000Z`,
        memberStatus: 'نشط',
        subscriptionStatus: 'متأخر',
      });
    }
    for (let i = 1; i <= 2; i++) {
      members.push({
        id: `m-${grp.id}-u${i}`,
        serial: serial++,
        name: `عضو صغير ${grp.id === 'grp-a' ? 'أ' : 'ب'}-${i}`,
        nationalId: `11000000${String(serial).padStart(2, '0')}`,
        birthDate: '2014-08-20', // 11 years on 2026-06-15 -> underage
        groupId: grp.id,
        groupName: grp.name,
        joinDate: `2026-02-${String(i).padStart(2, '0')}`,
        createdAt: `2026-02-${String(i).padStart(2, '0')}T12:00:00.000Z`,
        memberStatus: 'نشط',
        subscriptionStatus: 'مسدد',
      });
    }
  }

  const eligibleMembers = members.filter((m) => m.birthDate === '1995-03-10');
  const dues: Due[] = [];
  for (const m of eligibleMembers) {
    // 125 SAR founding
    dues.push({
      id: `2026_${m.id}_founding`,
      memberId: m.id,
      memberName: m.name,
      groupId: m.groupId,
      groupName: m.groupName,
      year: 2026,
      type: 'founding',
      amountDue: 125,
      amountPaid: 0,
      amountRemaining: 125,
      amountDueHalalas: toHalalas(125),
      amountPaidHalalas: 0,
      amountRemainingHalalas: toHalalas(125),
      status: 'overdue',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    // 12 months * 25 SAR = 300 SAR
    for (let mo = 0; mo < 12; mo++) {
      dues.push({
        id: `2026_${m.id}_monthly_${mo}`,
        memberId: m.id,
        memberName: m.name,
        groupId: m.groupId,
        groupName: m.groupName,
        year: 2026,
        type: 'monthly',
        monthKey: mo,
        amountDue: 25,
        amountPaid: 0,
        amountRemaining: 25,
        amountDueHalalas: toHalalas(25),
        amountPaidHalalas: 0,
        amountRemainingHalalas: toHalalas(25),
        status: 'overdue',
        createdAt: '2026-01-01T00:00:00.000Z',
      });
    }
  }

  return { members, eligibleMembers, dues };
}

function applyTestPayment(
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

  const payment: PaymentRecord = {
    id,
    receiptNumber: `RCP-${id}`,
    entryType: 'payment',
    isReversed: false,
    memberId: member.id,
    memberName: member.name,
    nationalId: member.nationalId,
    groupId: member.groupId,
    groupName: member.groupName,
    year,
    monthsLabel: 'تأسيس واشتراكات',
    dueAmount: amountSar,
    amount: amountSar,
    remainingAmount: 0,
    paymentMethod: 'تحويل بنكي',
    date,
    status: 'مكتمل',
    notes: '',
    cashTransactionId: `ct-${id}`,
    recordedByUid: ADMIN_USER.id,
    recordedByName: ADMIN_USER.name,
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
    description: `سداد ${member.name}`,
    idempotencyKey: `pay_${id}`,
    createdAt: `${date}T09:00:00.000Z`,
  };

  return { payment, cashTx };
}

test('T11-01. Members: 20 total = 16 eligible (15+) + 4 underage (<15) + incomplete DOB with zero double-counting', () => {
  const { members } = buildTask11Dataset();
  const res = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
    members,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues: [],
    subscriptions: [],
    payments: [],
    expenses: [],
    cashTransactions: [],
    marriageAids: [],
    marriageAidDisbursements: [],
    filter: { mode: 'year', selectedYear: 2026 },
    referenceDate: REF_DATE,
  });

  assert.equal(res.authorized, true);
  if (!res.authorized) return;

  assert.equal(res.memberStats.totalMembers, 20);
  assert.equal(res.memberStats.eligibleMembersCount, 16);
  assert.equal(res.memberStats.underageMembersCount, 4);
  assert.equal(res.memberStats.incompleteBirthDateCount, 0);
  assert.equal(res.memberStats.groupsCount, 2);
  assert.equal(
    res.memberStats.eligibleMembersCount +
      res.memberStats.underageMembersCount +
      res.memberStats.incompleteBirthDateCount,
    res.memberStats.totalMembers
  );

  // Also verify adding a member with missing/invalid birthDate keeps exact partition
  const withIncomplete: Member[] = [
    ...members,
    {
      id: 'm-inc',
      serial: 99,
      name: 'عضو بدون ميلاد',
      nationalId: '1999999999',
      birthDate: '',
      groupId: 'grp-a',
      groupName: GROUPS[0].name,
      joinDate: '2026-03-01',
      memberStatus: 'نشط',
      subscriptionStatus: 'مسدد',
    },
  ];
  const res2 = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
    members: withIncomplete,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues: [],
    subscriptions: [],
    payments: [],
    expenses: [],
    cashTransactions: [],
    marriageAids: [],
    marriageAidDisbursements: [],
    filter: { mode: 'year', selectedYear: 2026 },
    referenceDate: REF_DATE,
  });
  assert.equal(res2.authorized, true);
  if (!res2.authorized) return;
  assert.equal(res2.memberStats.totalMembers, 21);
  assert.equal(res2.memberStats.eligibleMembersCount, 16);
  assert.equal(res2.memberStats.underageMembersCount, 4);
  assert.equal(res2.memberStats.incompleteBirthDateCount, 1);

  // Group distribution sums to exact totalMembers including all ages
  const distSum = res2.groupDistribution.reduce((s, g) => s + g.totalMembers, 0);
  assert.equal(distSum, 21);
});

test('T11-02. Dues: 6,800 SAR dues appear strictly in dues, NOT as cash revenue or balance', () => {
  const { members, dues } = buildTask11Dataset();
  const res = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
    members,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues,
    subscriptions: [],
    payments: [],
    expenses: [],
    cashTransactions: [],
    marriageAids: [],
    marriageAidDisbursements: [],
    filter: { mode: 'year', selectedYear: 2026 },
    referenceDate: REF_DATE,
  });

  assert.equal(res.authorized, true);
  if (!res.authorized) return;

  assert.equal(res.duesStats.source, 'dues');
  assert.equal(res.duesStats.totalDue, 6800);
  assert.equal(res.duesStats.foundingDue, 2000);
  assert.equal(res.duesStats.monthlyDue, 4800);
  assert.equal(res.duesStats.totalPaidOnDues, 0);
  assert.equal(res.duesStats.totalUnpaidRemaining, 6800);
  // MUST NOT be treated as cash revenue!
  assert.equal(res.paymentsStats.periodCollected, 0);
  assert.equal(res.paymentsStats.cumulativeCollected, 0);
  assert.equal(res.balanceSummary?.currentBalance, 0);
  assert.equal(res.balanceSummary?.periodNetFlow, 0);
  // All 16 eligible with dues are unpaid; 4 underage are NOT auto-enrolled
  assert.equal(res.paymentsStats.evaluatedMembersCount, 16);
  assert.equal(res.paymentsStats.unpaidOverdueMembersCount, 16);
  assert.equal(res.paymentsStats.fullyPaidMembersCount, 0);
  assert.equal(res.paymentsStats.partialPaidMembersCount, 0);
});

test('T11-03 & T11-04. Revenues (5,000 SAR) + Expenses (1,200 general + 2,000 marriage aid = 3,200) -> Exact Balance 1,800 SAR', () => {
  const { members, eligibleMembers, dues } = buildTask11Dataset();
  const payments: PaymentRecord[] = [];
  const cashTransactions: CashTransaction[] = [];

  // 11 members pay full 425 SAR = 4,675 SAR; 1 member pays partial 325 SAR -> Total = 5,000 SAR
  for (let i = 0; i < 11; i++) {
    const { payment, cashTx } = applyTestPayment(
      dues,
      eligibleMembers[i],
      2026,
      425,
      `p-full-${i}`,
      '2026-02-15'
    );
    payments.push(payment);
    cashTransactions.push(cashTx);
  }
  const partialRes = applyTestPayment(dues, eligibleMembers[11], 2026, 325, 'p-part-1', '2026-03-10');
  payments.push(partialRes.payment);
  cashTransactions.push(partialRes.cashTx);

  // Add a REVERSED payment (must NOT be counted)
  payments.push({
    ...partialRes.payment,
    id: 'p-rev-orig',
    amount: 999,
    isReversed: true,
    status: 'معكوس',
  });

  // General expenses: 1,200 SAR active + 500 SAR reversed (must NOT be counted)
  const expenses: Expense[] = [
    {
      id: 'exp-1',
      operationNumber: 'EXP-001',
      title: 'تجهيز اجتماع الصندوق',
      category: 'تشغيلية',
      amount: 1200,
      date: '2026-03-20',
      year: 2026,
      status: 'نشط',
      isReversed: false,
      beneficiary: 'مورد أ',
      notes: '',
      paymentMethod: 'تحويل بنكي',
    } as Expense,
    {
      id: 'exp-rev',
      operationNumber: 'EXP-002',
      title: 'مصروف معكوس',
      category: 'تشغيلية',
      amount: 500,
      date: '2026-03-21',
      year: 2026,
      status: 'معكوس',
      isReversed: true,
      beneficiary: 'مورد ب',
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
    date: '2026-03-20',
    year: 2026,
    description: 'تجهيز اجتماع الصندوق',
    idempotencyKey: 'expense_exp-1',
    createdAt: '2026-03-20T10:00:00.000Z',
  });

  // Marriage aids: 2,000 SAR actually disbursed + 3,000 SAR approved-but-UNDISBURSED (must NOT be deducted!)
  const marriageAids: MarriageAid[] = [
    {
      id: 'ma-1',
      requestNumber: 'MA-001',
      memberId: eligibleMembers[0].id,
      memberName: eligibleMembers[0].name,
      nationalId: eligibleMembers[0].nationalId,
      birthDate: eligibleMembers[0].birthDate,
      groupId: eligibleMembers[0].groupId,
      groupName: eligibleMembers[0].groupName,
      amount: 2000,
      disbursedAmount: 2000,
      status: 'صُرفت بالكامل',
      dueDate: '2026-04-01',
      disbursementDate: '2026-04-05',
      notes: '',
    } as MarriageAid,
    {
      id: 'ma-2-pending',
      requestNumber: 'MA-002',
      memberId: eligibleMembers[1].id,
      memberName: eligibleMembers[1].name,
      nationalId: eligibleMembers[1].nationalId,
      birthDate: eligibleMembers[1].birthDate,
      groupId: eligibleMembers[1].groupId,
      groupName: eligibleMembers[1].groupName,
      amount: 3000,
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
      voucherNumber: 'VCH-001',
      entryType: 'disbursement',
      isReversed: false,
      memberId: eligibleMembers[0].id,
      memberNameSnapshot: eligibleMembers[0].name,
      groupIdSnapshot: eligibleMembers[0].groupId,
      groupNameSnapshot: eligibleMembers[0].groupName,
      amount: 2000,
      amountHalalas: toHalalas(2000),
      disbursementDate: '2026-04-05',
      paymentMethod: 'تحويل بنكي',
      notes: '',
    } as MarriageAidDisbursement,
    {
      id: 'mad-rev',
      aidId: 'ma-1',
      voucherNumber: 'VCH-002',
      entryType: 'disbursement',
      isReversed: true,
      memberId: eligibleMembers[0].id,
      memberNameSnapshot: eligibleMembers[0].name,
      groupIdSnapshot: eligibleMembers[0].groupId,
      groupNameSnapshot: eligibleMembers[0].groupName,
      amount: 1500,
      amountHalalas: toHalalas(1500),
      disbursementDate: '2026-04-06',
      paymentMethod: 'تحويل بنكي',
      notes: '',
    } as MarriageAidDisbursement,
  ];
  // Corresponding cash_transactions row for marriage aid (MUST NOT cause double deduction!)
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
    date: '2026-04-05',
    year: 2026,
    description: 'صرف معونة زواج VCH-001',
    idempotencyKey: 'mad_mad-1',
    createdAt: '2026-04-05T10:00:00.000Z',
  });

  const res = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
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

  assert.equal(res.authorized, true);
  if (!res.authorized) return;

  // Collected revenues
  assert.equal(res.paymentsStats.periodCollected, 5000);
  assert.equal(res.paymentsStats.cumulativeCollected, 5000);
  assert.equal(res.paymentsStats.periodPaymentsCount, 12);

  // Mutually exclusive member payment status counts: 11 full + 1 partial + 4 unpaid = 16
  assert.equal(res.paymentsStats.fullyPaidMembersCount, 11);
  assert.equal(res.paymentsStats.partialPaidMembersCount, 1);
  assert.equal(res.paymentsStats.unpaidOverdueMembersCount, 4);
  assert.equal(res.paymentsStats.unpaidMembersCount, 4);
  assert.equal(res.paymentsStats.evaluatedMembersCount, 16);

  // Remaining dues: 6,800 - 5,000 = 1,800 SAR
  assert.equal(res.duesStats.totalDue, 6800);
  assert.equal(res.duesStats.totalPaidOnDues, 5000);
  assert.equal(res.duesStats.totalUnpaidRemaining, 1800);

  // Expenses & marriage aid (NO double deduction, NO approved-undisbursed deducted)
  assert.equal(res.expensesStats?.periodGeneralExpenses, 1200);
  assert.equal(res.expensesStats?.periodMarriageAidDisbursed, 2000);
  assert.equal(res.expensesStats?.periodTotalActualExpenses, 3200);
  assert.equal(res.expensesStats?.periodDisbursementOpsCount, 2);
  assert.equal(res.expensesStats?.approvedUndisbursedMarriageAid, 3000);

  // Balance: 0 + 5,000 - 3,200 = 1,800 SAR (identical to Task 7 central balance & liquidity helper!)
  const central = computeUnifiedFundBalance({
    payments,
    expenses,
    cashTransactions,
    marriageAids,
    marriageAidDisbursements,
    selectedYear: 2026,
  });
  const liquidity = computeFundLiquidityHalalas(payments, expenses, cashTransactions, {
    marriageAids,
    marriageAidDisbursements,
  });

  assert.equal(res.balanceSummary?.currentBalance, 1800);
  assert.equal(res.balanceSummary?.currentBalance, central.currentBalance);
  assert.equal(res.balanceSummary?.currentBalance, liquidity.netBalance);
  assert.equal(res.balanceSummary?.periodNetFlow, 1800);
  assert.equal(res.balanceSummary?.cashLedgerSynced, true);

  // Monthly revenue-expense chart includes marriage aid in April (month index 3)
  assert.equal(res.revenueExpenseSeries[3].marriageAid, 2000);
  assert.equal(res.revenueExpenseSeries[3].expenses, 2000);
  assert.equal(res.revenueExpenseSeries[3].net, -2000);
});

test('T11-05. Overdue arrears strictly separate current year, prior years, and exclude future scheduled year', () => {
  const { members, eligibleMembers, dues } = buildTask11Dataset();
  // Add prior year 2025 overdue due: 300 SAR + 150 SAR = 450 SAR
  dues.push(
    {
      id: '2025_m1_founding',
      memberId: eligibleMembers[0].id,
      memberName: eligibleMembers[0].name,
      groupId: eligibleMembers[0].groupId,
      groupName: eligibleMembers[0].groupName,
      year: 2025,
      type: 'founding',
      amountDue: 300,
      amountPaid: 0,
      amountRemaining: 300,
      amountDueHalalas: toHalalas(300),
      amountPaidHalalas: 0,
      amountRemainingHalalas: toHalalas(300),
      status: 'overdue',
      createdAt: '2025-01-01T00:00:00.000Z',
    },
    {
      id: '2025_m2_monthly_0',
      memberId: eligibleMembers[1].id,
      memberName: eligibleMembers[1].name,
      groupId: eligibleMembers[1].groupId,
      groupName: eligibleMembers[1].groupName,
      year: 2025,
      type: 'monthly',
      monthKey: 0,
      amountDue: 150,
      amountPaid: 0,
      amountRemaining: 150,
      amountDueHalalas: toHalalas(150),
      amountPaidHalalas: 0,
      amountRemainingHalalas: toHalalas(150),
      status: 'overdue',
      createdAt: '2025-01-01T00:00:00.000Z',
    },
    // Add FUTURE 2027 upcoming due: 1,000 SAR (MUST NOT be counted as overdue!)
    {
      id: '2027_m1_founding',
      memberId: eligibleMembers[0].id,
      memberName: eligibleMembers[0].name,
      groupId: eligibleMembers[0].groupId,
      groupName: eligibleMembers[0].groupName,
      year: 2027,
      type: 'founding',
      amountDue: 1000,
      amountPaid: 0,
      amountRemaining: 1000,
      amountDueHalalas: toHalalas(1000),
      amountPaidHalalas: 0,
      amountRemainingHalalas: toHalalas(1000),
      status: 'upcoming',
      createdAt: '2026-06-01T00:00:00.000Z',
    }
  );

  const res2026 = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
    members,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues,
    subscriptions: [],
    payments: [],
    expenses: [],
    cashTransactions: [],
    marriageAids: [],
    marriageAidDisbursements: [],
    filter: { mode: 'year', selectedYear: 2026 },
    referenceDate: REF_DATE,
  });
  assert.equal(res2026.authorized, true);
  if (!res2026.authorized) return;

  assert.equal(res2026.duesStats.overdueInPeriod, 6800);
  assert.equal(res2026.duesStats.priorYearsOverdue, 450);
  assert.equal(res2026.duesStats.allYearsTotalOverdue, 7250); // 6800 + 450 (2027 excluded!)
  assert.deepEqual(
    res2026.overdueByYear.map((y) => ({ year: y.year, total: y.totalRemaining })),
    [
      { year: 2025, total: 450 },
      { year: 2026, total: 6800 },
    ]
  );

  // Viewing future year 2027: unpaid dues are categorized as upcoming, NOT overdue
  const res2027 = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
    members,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues,
    subscriptions: [],
    payments: [],
    expenses: [],
    cashTransactions: [],
    marriageAids: [],
    marriageAidDisbursements: [],
    filter: { mode: 'year', selectedYear: 2027 },
    referenceDate: REF_DATE,
  });
  assert.equal(res2027.authorized, true);
  if (!res2027.authorized) return;
  assert.equal(res2027.duesStats.isFutureYear, true);
  assert.equal(res2027.duesStats.overdueInPeriod, 0);
  assert.equal(res2027.duesStats.upcomingFutureRemaining, 1000);
  assert.equal(res2027.paymentsStats.unpaidOverdueMembersCount, 0);
  assert.equal(res2027.paymentsStats.unpaidUpcomingMembersCount, 1);
  assert.equal(res2027.overdueAlerts.length, 0);
});

test('T11-06. Qittat (700 SAR + participant payments + isolated cash tx) NEVER change general fund stats or balance', () => {
  const { members, eligibleMembers, dues } = buildTask11Dataset();
  const { payment, cashTx } = applyTestPayment(dues, eligibleMembers[0], 2026, 425, 'p-1', '2026-02-01');

  // Even if Qitta cash transactions are injected into cash_transactions with category='qitta'
  const qittaIncomeTx: CashTransaction = {
    id: 'ct-qitta-in',
    type: 'qitta_payment',
    direction: 'income',
    category: 'qitta',
    sourceType: 'qitta',
    sourceId: 'q-1',
    entryType: 'entry',
    amount: 700,
    amountHalalas: toHalalas(700),
    date: '2026-03-01',
    year: 2026,
    description: 'قطة مناسبة عائلية 700 ريال',
    idempotencyKey: 'qitta_in_1',
    createdAt: '2026-03-01T10:00:00.000Z',
  };
  const qittaExpenseTx: CashTransaction = {
    id: 'ct-qitta-out',
    type: 'qitta_payment',
    direction: 'expense',
    category: 'qitta',
    sourceType: 'qitta',
    sourceId: 'q-1',
    entryType: 'entry',
    amount: 700,
    amountHalalas: toHalalas(700),
    date: '2026-03-05',
    year: 2026,
    description: 'صرف قطة 700 ريال',
    idempotencyKey: 'qitta_out_1',
    createdAt: '2026-03-05T10:00:00.000Z',
  };
  // Standalone Qitta entities (700 SAR)
  const _qitta: Qitta = {
    id: 'q-1',
    name: 'قطة ضيافة',
    reason: 'مناسبة',
    description: '',
    createdAt: '2026-03-01',
    totalAmount: 700,
    collectedAmount: 700,
    remainingAmount: 0,
    status: 'مكتملة السداد',
    participants: [
      { memberId: eligibleMembers[0].id, memberName: eligibleMembers[0].name, shareAmount: 350, paidAmount: 350, status: 'مسدد بالكامل', groupId: 'grp-a' },
      { memberId: eligibleMembers[1].id, memberName: eligibleMembers[1].name, shareAmount: 350, paidAmount: 350, status: 'مسدد بالكامل', groupId: 'grp-a' },
    ],
  };
  const _qittaPayments: QittaPayment[] = [];
  void _qitta;
  void _qittaPayments;

  const before = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
    members,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues,
    subscriptions: [],
    payments: [payment],
    expenses: [],
    cashTransactions: [cashTx],
    marriageAids: [],
    marriageAidDisbursements: [],
    filter: { mode: 'year', selectedYear: 2026 },
    referenceDate: REF_DATE,
  });

  const after = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
    members,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues,
    subscriptions: [],
    payments: [payment],
    expenses: [],
    cashTransactions: [cashTx, qittaIncomeTx, qittaExpenseTx],
    marriageAids: [],
    marriageAidDisbursements: [],
    filter: { mode: 'year', selectedYear: 2026 },
    referenceDate: REF_DATE,
  });

  assert.equal(before.authorized && after.authorized, true);
  if (!before.authorized || !after.authorized) return;

  assert.equal(after.balanceSummary?.currentBalance, 425);
  assert.equal(after.balanceSummary?.currentBalance, before.balanceSummary?.currentBalance);
  assert.equal(after.paymentsStats.periodCollected, before.paymentsStats.periodCollected);
  assert.equal(after.expensesStats?.periodTotalActualExpenses, 0);
  assert.equal(after.balanceSummary?.qittaExcludedCount, 2);
});

test('T11-07. Live updates & cache deduplication: recording new payment/expense updates metrics immediately without double-counting duplicate IDs', () => {
  const { members, eligibleMembers, dues } = buildTask11Dataset();
  const r1 = applyTestPayment(dues, eligibleMembers[0], 2026, 425, 'p-1', '2026-02-01');

  const snap1 = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
    members,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues,
    subscriptions: [],
    payments: [r1.payment],
    expenses: [],
    cashTransactions: [r1.cashTx],
    marriageAids: [],
    marriageAidDisbursements: [],
    filter: { mode: 'year', selectedYear: 2026 },
    referenceDate: REF_DATE,
  });
  assert.equal(snap1.authorized, true);
  if (!snap1.authorized) return;
  assert.equal(snap1.balanceSummary?.currentBalance, 425);

  // Add second payment + new expense + intentionally duplicate r1.payment ID to simulate noisy cache refresh
  const r2 = applyTestPayment(dues, eligibleMembers[1], 2026, 425, 'p-2', '2026-04-10');
  const exp: Expense = {
    id: 'e-live-1',
    operationNumber: 'EXP-10',
    title: 'ضيافة',
    category: 'ضيافة',
    amount: 150,
    date: '2026-04-12',
    year: 2026,
    status: 'نشط',
    isReversed: false,
    beneficiary: 'متجر',
    notes: '',
    paymentMethod: 'نقدي',
  } as Expense;

  const snap2 = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
    members,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues: [...dues, dues[0]], // duplicate due ID
    subscriptions: [],
    payments: [r1.payment, r1.payment, r2.payment], // duplicate payment ID
    expenses: [exp, exp], // duplicate expense ID
    cashTransactions: [r1.cashTx, r2.cashTx],
    marriageAids: [],
    marriageAidDisbursements: [],
    filter: { mode: 'year', selectedYear: 2026 },
    referenceDate: REF_DATE,
  });
  assert.equal(snap2.authorized, true);
  if (!snap2.authorized) return;

  assert.equal(snap2.duesStats.totalDue, 6800); // NOT duplicated!
  assert.equal(snap2.paymentsStats.periodCollected, 850); // 425 + 425, NOT 1275!
  assert.equal(snap2.expensesStats?.periodGeneralExpenses, 150); // NOT 300!
  assert.equal(snap2.balanceSummary?.currentBalance, 700); // 850 - 150 = 700!
});

test('T11-08. Year switching & period modes update yearly stats while keeping cumulative balance STRICTLY constant', () => {
  const { members, eligibleMembers, dues } = buildTask11Dataset();
  dues.push({
    id: '2025_m1_founding',
    memberId: eligibleMembers[0].id,
    memberName: eligibleMembers[0].name,
    groupId: 'grp-a',
    groupName: GROUPS[0].name,
    year: 2025,
    type: 'founding',
    amountDue: 1000,
    amountPaid: 0,
    amountRemaining: 1000,
    amountDueHalalas: toHalalas(1000),
    amountPaidHalalas: 0,
    amountRemainingHalalas: toHalalas(1000),
    status: 'overdue',
    createdAt: '2025-01-01T00:00:00.000Z',
  });

  const p2025 = applyTestPayment(dues, eligibleMembers[0], 2025, 1000, 'p-2025', '2025-05-01');
  const p2026 = applyTestPayment(dues, eligibleMembers[0], 2026, 425, 'p-2026', '2026-02-01');
  const exp2025: Expense = {
    id: 'e-2025',
    operationNumber: 'EXP-25',
    title: 'مصروف 2025',
    category: 'إدارية',
    amount: 200,
    date: '2025-06-01',
    year: 2025,
    status: 'نشط',
    isReversed: false,
    beneficiary: 'جهة',
    notes: '',
    paymentMethod: 'تحويل بنكي',
  } as Expense;
  const exp2026: Expense = {
    id: 'e-2026',
    operationNumber: 'EXP-26',
    title: 'مصروف 2026',
    category: 'إدارية',
    amount: 500,
    date: '2026-03-01',
    year: 2026,
    status: 'نشط',
    isReversed: false,
    beneficiary: 'جهة',
    notes: '',
    paymentMethod: 'تحويل بنكي',
  } as Expense;

  const base = {
    currentUser: ADMIN_USER,
    members,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues,
    subscriptions: [],
    payments: [p2025.payment, p2026.payment],
    expenses: [exp2025, exp2026],
    cashTransactions: [p2025.cashTx, p2026.cashTx],
    marriageAids: [],
    marriageAidDisbursements: [],
    referenceDate: REF_DATE,
  };

  // Cumulative balance = (1000 + 425) - (200 + 500) = 725 SAR across ALL filter modes!
  const v2025 = computeDashboardAnalytics({ ...base, filter: { mode: 'year', selectedYear: 2025 } });
  const v2026 = computeDashboardAnalytics({ ...base, filter: { mode: 'year', selectedYear: 2026 } });
  const vAll = computeDashboardAnalytics({ ...base, filter: { mode: 'all' } });
  const vRange = computeDashboardAnalytics({
    ...base,
    filter: { mode: 'range', fromDate: '2026-01-01', toDate: '2026-02-28' },
  });

  assert.ok(v2025.authorized && v2026.authorized && vAll.authorized && vRange.authorized);
  if (!v2025.authorized || !v2026.authorized || !vAll.authorized || !vRange.authorized) return;

  assert.equal(v2025.balanceSummary?.currentBalance, 725);
  assert.equal(v2026.balanceSummary?.currentBalance, 725);
  assert.equal(vAll.balanceSummary?.currentBalance, 725);
  assert.equal(vRange.balanceSummary?.currentBalance, 725);

  // Distinct yearly net flow & dues
  assert.equal(v2025.duesStats.totalDue, 1000);
  assert.equal(v2025.paymentsStats.periodCollected, 1000);
  assert.equal(v2025.balanceSummary?.periodNetFlow, 800); // 1000 - 200

  assert.equal(v2026.duesStats.totalDue, 6800);
  assert.equal(v2026.paymentsStats.periodCollected, 425);
  assert.equal(v2026.balanceSummary?.periodNetFlow, -75); // 425 - 500

  assert.equal(vAll.revenueExpenseGranularity, 'yearly');
  assert.equal(vAll.paymentsStats.periodCollected, 1425);
  assert.equal(vAll.balanceSummary?.periodNetFlow, 725);

  // Date range Jan–Feb 2026 captures p2026 (425) and excludes exp2026 (March)
  assert.equal(vRange.paymentsStats.periodCollected, 425);
  assert.equal(vRange.expensesStats?.periodGeneralExpenses, 0);
  assert.equal(vRange.balanceSummary?.periodNetFlow, 425);
});

test('T11-09. Group Leader strictly sees ONLY their own group, zero fund-wide data, and cross-group request is DENIED', () => {
  const { members, eligibleMembers, dues } = buildTask11Dataset();
  const memberA = eligibleMembers.find((m) => m.groupId === 'grp-a')!;
  const memberB = eligibleMembers.find((m) => m.groupId === 'grp-b')!;
  const pA = applyTestPayment(dues, memberA, 2026, 425, 'p-a', '2026-02-01');
  const pB = applyTestPayment(dues, memberB, 2026, 425, 'p-b', '2026-02-02');
  const secretAudit: AuditLog = {
    id: 'al-secret',
    action: 'expense_created',
    section: 'expenses',
    performedByUid: ADMIN_USER.id,
    performedByName: 'مدير الصندوق',
    performedByRole: 'مدير الصندوق',
    description: 'مصروف سري للصندوق العام',
    status: 'success',
    details: {},
    timestamp: new Date('2026-03-01T10:00:00Z'),
  };

  // Even when FULL unfiltered dataset is passed, service layer strictly isolates grp-a
  const leaderView = computeDashboardAnalytics({
    currentUser: GROUP_LEADER_A,
    members,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues,
    subscriptions: [],
    payments: [pA.payment, pB.payment],
    expenses: [
      {
        id: 'e-1',
        operationNumber: 'EXP-1',
        title: 'مصروف عام',
        category: 'عامة',
        amount: 900,
        date: '2026-03-01',
        year: 2026,
        status: 'نشط',
      } as Expense,
    ],
    cashTransactions: [pA.cashTx, pB.cashTx],
    marriageAids: [],
    marriageAidDisbursements: [],
    auditLogs: [secretAudit],
    filter: { mode: 'year', selectedYear: 2026 },
    referenceDate: REF_DATE,
  });

  assert.equal(leaderView.authorized, true);
  if (!leaderView.authorized) return;

  assert.equal(leaderView.memberStats.totalMembers, 10);
  assert.equal(leaderView.memberStats.eligibleMembersCount, 8);
  assert.equal(leaderView.memberStats.underageMembersCount, 2);
  assert.equal(leaderView.memberStats.groupsCount, 1);
  assert.equal(leaderView.duesStats.totalDue, 3400); // 8 * 425
  assert.equal(leaderView.paymentsStats.periodCollected, 425); // ONLY grp-a!
  assert.equal(leaderView.recentPayments.every((p) => p.groupId === 'grp-a'), true);
  assert.equal(leaderView.recentlyAddedMembers.every((m) => m.member.groupId === 'grp-a'), true);
  assert.equal(leaderView.overdueAlerts.every((a) => a.member.groupId === 'grp-a'), true);
  assert.equal(leaderView.groupDistribution.length, 1);
  assert.equal(leaderView.groupDistribution[0].groupId, 'grp-a');

  // Fund-wide balance, expenses, marriage aids, and admin audit logs MUST be hidden/null
  assert.equal(leaderView.balanceSummary, null);
  assert.equal(leaderView.expensesStats, null);
  assert.equal(leaderView.expenseCategories.length, 0);
  assert.equal(leaderView.recentOutflows.length, 0);
  assert.equal(leaderView.recentActivities.some((a) => a.id === 'al-secret'), false);
  assert.equal(leaderView.revenueExpenseSeries.every((pt) => pt.expenses === 0), true);

  // Attempting to explicitly request grp-b is REJECTED at service layer
  const crossGroupAttempt = computeDashboardAnalytics({
    currentUser: GROUP_LEADER_A,
    members,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues,
    subscriptions: [],
    payments: [pA.payment, pB.payment],
    expenses: [],
    cashTransactions: [],
    marriageAids: [],
    marriageAidDisbursements: [],
    filter: { mode: 'year', selectedYear: 2026, requestedGroupId: 'grp-b' },
    referenceDate: REF_DATE,
  });
  assert.equal(crossGroupAttempt.authorized, false);
  if (!crossGroupAttempt.authorized) {
    assert.equal(crossGroupAttempt.reason, 'cross_group_denied');
  }
});

test('T11-10. Qitta Manager is strictly blocked from Dashboard & only allowed the single qittat menu item', () => {
  assert.equal(canAccessPage(QITTA_MANAGER, 'dashboard'), false);
  assert.equal(canAccessPage(QITTA_MANAGER, 'qittat'), true);
  assert.equal(getDefaultLandingPage(QITTA_MANAGER), 'qittat');
  assert.deepEqual(
    sanitizePermissionsForRole('مسؤول القطات', ['dashboard', 'members', 'qittat', 'settings']),
    ['qittat']
  );

  const denied = computeDashboardAnalytics({
    currentUser: QITTA_MANAGER,
    members: [],
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues: [],
    subscriptions: [],
    payments: [],
    expenses: [],
    cashTransactions: [],
    marriageAids: [],
    marriageAidDisbursements: [],
    filter: { mode: 'year', selectedYear: 2026 },
  });
  assert.equal(denied.authorized, false);
  if (!denied.authorized) {
    assert.equal(denied.reason, 'qitta_manager_blocked');
  }
});

test('T11-11. Empty state vs Loading vs Partial Load Error strictly distinguish genuine zero from missing/failed data', () => {
  // 1) Loading state
  const loadingState = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
    members: [],
    groups: [],
    yearConfigs: [],
    dues: [],
    subscriptions: [],
    payments: [],
    expenses: [],
    cashTransactions: [],
    marriageAids: [],
    marriageAidDisbursements: [],
    dataLoaded: false,
    filter: { mode: 'year' },
  });
  assert.equal(loadingState.authorized, true);
  if (!loadingState.authorized) return;
  assert.equal(loadingState.sectionStatus.balance, 'loading');
  assert.equal(loadingState.sectionStatus.members, 'loading');
  assert.equal(loadingState.sectionStatus.dues, 'loading');

  // 2) Genuine empty database (no errors, loaded = true)
  const emptyState = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
    members: [],
    groups: [],
    yearConfigs: [],
    dues: [],
    subscriptions: [],
    payments: [],
    expenses: [],
    cashTransactions: [],
    marriageAids: [],
    marriageAidDisbursements: [],
    dataLoaded: true,
    loadErrors: {},
    filter: { mode: 'year' },
  });
  assert.equal(emptyState.authorized, true);
  if (!emptyState.authorized) return;
  assert.equal(emptyState.hasAnyError, false);
  assert.equal(emptyState.hasAnyFinancialData, false);
  assert.equal(emptyState.sectionStatus.balance, 'empty');
  assert.equal(emptyState.sectionStatus.payments, 'empty');
  assert.equal(emptyState.balanceSummary?.currentBalance, 0);
  assert.equal(emptyState.recentActivities.length, 0); // ZERO fake activities!
  assert.equal(emptyState.recentlyAddedMembers.length, 0); // ZERO fake members!

  // 3) Partial load error (expenses failed to load -> balance MUST be marked 'error', not misleading zero!)
  const partialErr = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
    members: buildTask11Dataset().members,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues: [],
    subscriptions: [],
    payments: [],
    expenses: [],
    cashTransactions: [],
    marriageAids: [],
    marriageAidDisbursements: [],
    dataLoaded: true,
    loadErrors: { expenses: 'تعذر تحميل المصروفات العامة.' },
    filter: { mode: 'year', selectedYear: 2026 },
    referenceDate: REF_DATE,
  });
  assert.equal(partialErr.authorized, true);
  if (!partialErr.authorized) return;
  assert.equal(partialErr.hasAnyError, true);
  assert.equal(partialErr.hasPartialErrors, true);
  assert.equal(partialErr.sectionStatus.members, 'ready');
  assert.equal(partialErr.sectionStatus.expenses, 'error');
  assert.equal(partialErr.sectionStatus.balance, 'error'); // composite total flagged!
  assert.equal(partialErr.failedSections.length, 1);
  assert.equal(partialErr.failedSections[0].key, 'expenses');
});

test('T11-12. Recent activities, recently added members sorting (newest-first), & zero hardcoded/mock data in DashboardPage', () => {
  const { members } = buildTask11Dataset();
  const newestMember: Member = {
    id: 'm-brand-new',
    serial: 500,
    name: 'عضو مضاف للتو',
    nationalId: '1099999999',
    birthDate: '2012-01-01', // underage (14)
    groupId: 'grp-b',
    groupName: GROUPS[1].name,
    joinDate: '2026-06-15',
    createdAt: '2026-06-15T14:30:00.000Z',
    memberStatus: 'نشط',
    subscriptionStatus: 'مسدد',
  };
  const logs: AuditLog[] = [
    {
      id: 'al-old',
      action: 'group_created',
      section: 'groups',
      performedByUid: ADMIN_USER.id,
      performedByName: 'مدير الصندوق',
      performedByRole: 'مدير الصندوق',
      description: 'إنشاء مجموعة قديمة',
      status: 'success',
      details: {},
      timestamp: new Date('2026-01-05T10:00:00Z'),
    },
    {
      id: 'al-new',
      action: 'payment_recorded_atomic',
      section: 'payments',
      performedByUid: ADMIN_USER.id,
      performedByName: 'مدير الصندوق',
      performedByRole: 'مدير الصندوق',
      description: 'تسجيل دفعة جديدة',
      status: 'success',
      details: {},
      timestamp: new Date('2026-06-15T15:00:00Z'),
    },
  ];

  const res = computeDashboardAnalytics({
    currentUser: ADMIN_USER,
    members: [...members, newestMember],
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    dues: [],
    subscriptions: [],
    payments: [],
    expenses: [],
    cashTransactions: [],
    marriageAids: [],
    marriageAidDisbursements: [],
    auditLogs: logs,
    filter: { mode: 'year', selectedYear: 2026 },
    referenceDate: REF_DATE,
  });

  assert.equal(res.authorized, true);
  if (!res.authorized) return;

  assert.equal(res.recentlyAddedMembers[0].member.id, 'm-brand-new');
  assert.equal(res.recentlyAddedMembers[0].ageDetails.status, 'underage');
  assert.equal(res.recentActivities[0].id, 'al-new');
  assert.equal(res.recentActivities[0].title, 'تسجيل سداد موحد');
  assert.equal(res.recentActivities[0].sectionLabel, 'المدفوعات');

  // Verify DashboardPage delegates directly to centralized analytics engine and contains no synthetic defaults
  const dashSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/pages/DashboardPage.tsx'),
    'utf8'
  );
  assert.equal(dashSrc.includes('computeDashboardAnalytics'), true);
  assert.equal(dashSrc.includes('createDefaultSubscription'), false);
  assert.equal(dashSrc.includes('mockData'), false);
});
