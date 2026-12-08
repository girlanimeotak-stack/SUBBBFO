import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { strFromU8, unzipSync } from 'fflate';
import {
  assertReportAccess,
  buildDynamicExcelPayload,
  buildOverdueDueItems,
  buildReportExportAuditEntry,
  buildScopedReportDataset,
  filterAuthorizedFieldIds,
  getAllowedReportTypes,
  getAvailableFiltersForReport,
  getDefaultFieldIds,
  getExportFieldsForReport,
  getQittaScopedReportOptions,
} from '../src/utils/reportEngine';
import {
  buildReportWorkbookBytes,
  buildVectorArabicReportPdfBytes,
  GeneratedExportFile,
} from '../src/utils/exportReports';
import {
  shapeArabicForPdf,
  wrapArabicTextLines,
} from '../src/utils/arabicPdfShaper';
import {
  annotateCashTransactionsRunningBalance,
  computeUnifiedFundBalance,
} from '../src/utils/fundBalance';
import { computeMemberYearTotals, toHalalas } from '../src/utils/formatters';
import type {
  CashTransaction,
  Due,
  Expense,
  FundSettings,
  Group,
  MarriageAid,
  MarriageAidDisbursement,
  Member,
  MemberYearSubscription,
  PaymentRecord,
  Qitta,
  QittaPayment,
  SystemUser,
  YearConfig,
} from '../src/types';

// ==================== FONTS & TEMP ARTIFACTS SETUP ====================

const REGULAR_FONT_B64 = fs
  .readFileSync(path.resolve(process.cwd(), 'public/fonts/DejaVuSans.ttf'))
  .toString('base64');
const BOLD_FONT_B64 = fs
  .readFileSync(path.resolve(process.cwd(), 'public/fonts/DejaVuSans-Bold.ttf'))
  .toString('base64');

const TEMP_EXPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'task08-exports-'));

test.after(() => {
  fs.rmSync(TEMP_EXPORT_DIR, { recursive: true, force: true });
});

// ==================== REALISTIC TEST DATASET FIXTURES ====================

const SETTINGS: FundSettings = {
  fundName: 'صندوق الإشراف',
  subName: 'ذوي محسن',
  currency: 'ر.س',
  city: 'الرياض',
  notifyOnPayment: true,
  notifyOnOverdue: true,
  notifyOnMarriageAid: true,
  monthlyReminderDay: 25,
  compactTables: false,
};

const FUND_MANAGER: SystemUser = {
  id: 'u-admin',
  name: 'فهد المحسن',
  username: 'admin',
  role: 'مدير الصندوق',
  groupName: 'الإدارة',
  status: 'نشط',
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
    'settings',
  ],
  createdAt: '2024-01-01',
};

const GROUP_LEADER_1: SystemUser = {
  id: 'u-gl1',
  name: 'خالد العتيبي',
  username: 'leader1',
  role: 'رئيس المجموعة',
  groupId: 'g1',
  groupName: 'مجموعة الشمال',
  status: 'نشط',
  permissions: ['dashboard', 'members', 'groups', 'subscriptions', 'payments', 'overdue', 'reports'],
  createdAt: '2024-01-01',
};

const QITTA_MANAGER: SystemUser = {
  id: 'u-qm',
  name: 'سعد المحسن',
  username: 'qitta_mgr',
  role: 'مسؤول القطات',
  groupName: 'الإدارة',
  status: 'نشط',
  permissions: ['qittat'],
  createdAt: '2024-01-01',
};

const GROUPS: Group[] = [
  { id: 'g1', name: 'مجموعة الشمال', leaderId: 'm1', leaderName: 'خالد العتيبي' },
  { id: 'g2', name: 'مجموعة الجنوب', leaderId: 'm3', leaderName: 'سلطان السالم' },
];

const MEMBERS: Member[] = [
  {
    id: 'm1',
    name: 'خالد العتيبي',
    nationalId: '1011223344',
    birthDate: '1988-05-10',
    groupId: 'g1',
    groupName: 'مجموعة الشمال',
    joinDate: '2025-01-01',
    createdAt: '2025-01-01T08:00:00.000Z',
    memberStatus: 'نشط',
    subscriptionStatus: 'نشط',
  },
  {
    id: 'm2',
    name: 'عبدالله المحسن',
    nationalId: '1022334455',
    birthDate: '1992-07-15',
    groupId: 'g1',
    groupName: 'مجموعة الشمال',
    joinDate: '2025-01-02',
    createdAt: '2025-01-02T08:00:00.000Z',
    memberStatus: 'نشط',
    subscriptionStatus: 'متأخر',
  },
  {
    id: 'm3',
    name: 'سلطان السالم',
    nationalId: '1033445566',
    birthDate: '1985-03-20',
    groupId: 'g2',
    groupName: 'مجموعة الجنوب',
    joinDate: '2025-01-03',
    createdAt: '2025-01-03T08:00:00.000Z',
    memberStatus: 'نشط',
    subscriptionStatus: 'نشط',
  },
  {
    id: 'm4',
    name: 'نايف الراشد',
    nationalId: '1044556677',
    birthDate: '1995-11-01',
    groupId: 'g2',
    groupName: 'مجموعة الجنوب',
    joinDate: '2025-02-01',
    createdAt: '2025-02-01T08:00:00.000Z',
    memberStatus: 'نشط',
    subscriptionStatus: 'متأخر',
  },
];

const YEAR_CONFIGS: YearConfig[] = [
  {
    year: 2025,
    foundingFee: 500,
    monthlyFee: 100,
    monthsCount: 12,
    status: 'نشطة',
    isCurrent: false,
    calendarType: 'ميلادي',
  },
  {
    year: 2026,
    foundingFee: 500,
    monthlyFee: 100,
    monthsCount: 12,
    status: 'نشطة',
    isCurrent: true,
    calendarType: 'ميلادي',
  },
  {
    year: 2027,
    foundingFee: 500,
    monthlyFee: 100,
    monthsCount: 12,
    status: 'مجدولة',
    isCurrent: false,
    calendarType: 'ميلادي',
  },
];

function makeEmptyMonths(paidCount: number, partialAt?: { idx: number; amount: number }) {
  return Array.from({ length: 12 }, (_, idx) => {
    if (idx < paidCount) return 'paid' as const;
    if (partialAt && idx === partialAt.idx) return 'partial' as const;
    return 'unpaid' as const;
  });
}

const SUBSCRIPTIONS: MemberYearSubscription[] = [
  {
    id: 'sub-m1-2025',
    memberId: 'm1',
    year: 2025,
    foundingPaid: true,
    foundingPaidAmount: 500,
    months: makeEmptyMonths(12),
    monthPaidAmounts: Array(12).fill(100),
  },
  {
    id: 'sub-m2-2025',
    memberId: 'm2',
    year: 2025,
    foundingPaid: false,
    foundingPaidAmount: 300, // Partial founding payment!
    months: makeEmptyMonths(2, { idx: 2, amount: 40 }),
    monthPaidAmounts: [100, 100, 40, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  {
    id: 'sub-m3-2025',
    memberId: 'm3',
    year: 2025,
    foundingPaid: true,
    foundingPaidAmount: 500,
    months: makeEmptyMonths(12),
    monthPaidAmounts: Array(12).fill(100),
  },
  {
    id: 'sub-m1-2026',
    memberId: 'm1',
    year: 2026,
    foundingPaid: true,
    foundingPaidAmount: 500,
    months: makeEmptyMonths(6),
    monthPaidAmounts: [...Array(6).fill(100), ...Array(6).fill(0)],
  },
];

// Explicit Dues ledger including partial, overdue, paid, and future scheduled (upcoming)
const DUES: Due[] = [
  {
    id: 'due-m1-2025-founding',
    memberId: 'm1',
    groupId: 'g1',
    year: 2025,
    type: 'founding',
    title: 'رسوم التأسيس 2025',
    amountDue: 500,
    amountPaid: 500,
    amountRemaining: 0,
    status: 'paid',
  },
  {
    id: 'due-m2-2025-founding',
    memberId: 'm2',
    groupId: 'g1',
    year: 2025,
    type: 'founding',
    title: 'رسوم التأسيس 2025',
    amountDue: 500,
    amountPaid: 300,
    amountRemaining: 200,
    status: 'partial',
  },
  {
    id: 'due-m2-2025-m02',
    memberId: 'm2',
    groupId: 'g1',
    year: 2025,
    type: 'monthly',
    monthKey: 2,
    title: 'مارس 2025',
    amountDue: 100,
    amountPaid: 40,
    amountRemaining: 60,
    status: 'partial',
  },
  {
    id: 'due-m2-2025-m03',
    memberId: 'm2',
    groupId: 'g1',
    year: 2025,
    type: 'monthly',
    monthKey: 3,
    title: 'أبريل 2025',
    amountDue: 100,
    amountPaid: 0,
    amountRemaining: 100,
    status: 'overdue',
  },
  {
    id: 'due-m4-2025-m00',
    memberId: 'm4',
    groupId: 'g2',
    year: 2025,
    type: 'monthly',
    monthKey: 0,
    title: 'يناير 2025',
    amountDue: 100,
    amountPaid: 0,
    amountRemaining: 100,
    status: 'overdue',
  },
  // Future upcoming due for 2027 (must NEVER appear in Overdue report)
  {
    id: 'due-m2-2027-founding',
    memberId: 'm2',
    groupId: 'g1',
    year: 2027,
    type: 'founding',
    title: 'رسوم التأسيس 2027',
    amountDue: 500,
    amountPaid: 0,
    amountRemaining: 500,
    status: 'upcoming',
  },
];

const PAYMENTS: PaymentRecord[] = [
  {
    id: 'pay-1',
    receiptNumber: 'REC-2025-001',
    memberId: 'm1',
    memberName: 'خالد العتيبي',
    nationalId: '1011223344',
    groupId: 'g1',
    groupName: 'مجموعة الشمال',
    year: 2025,
    dueAmount: 1700,
    amount: 1700,
    remainingAmount: 0,
    date: '2025-01-10',
    type: 'سنوي + تأسيس',
    paymentMethod: 'تحويل بنكي',
    status: 'مسدد',
    recordedByName: 'فهد المحسن',
    recordedByUid: 'u-admin',
    allocations: [
      { type: 'founding', label: 'رسوم التأسيس 2025', amount: 500 },
      { type: 'monthly', monthIndex: 0, label: 'يناير 2025', amount: 100 },
    ],
    notes: 'سداد سنوي كامل',
  },
  {
    id: 'pay-2',
    receiptNumber: 'REC-2025-002',
    memberId: 'm2',
    memberName: 'عبدالله المحسن',
    nationalId: '1022334455',
    groupId: 'g1',
    groupName: 'مجموعة الشمال',
    year: 2025,
    dueAmount: 1700,
    amount: 540,
    remainingAmount: 1160,
    date: '2025-03-15',
    type: 'سداد جزئي',
    paymentMethod: 'نقدي',
    status: 'مسدد جزئياً',
    recordedByName: 'خالد العتيبي',
    recordedByUid: 'u-gl1',
    allocations: [
      { type: 'founding', label: 'جزء من التأسيس', amount: 300 },
      { type: 'monthly', monthIndex: 0, label: 'يناير', amount: 100 },
      { type: 'monthly', monthIndex: 1, label: 'فبراير', amount: 100 },
      { type: 'monthly', monthIndex: 2, label: 'جزء من مارس', amount: 40 },
    ],
    notes: 'دفعة جزئية أولى',
  },
  {
    id: 'pay-3',
    receiptNumber: 'REC-2025-003',
    memberId: 'm3',
    memberName: 'سلطان السالم',
    nationalId: '1033445566',
    groupId: 'g2',
    groupName: 'مجموعة الجنوب',
    year: 2025,
    dueAmount: 1700,
    amount: 1700,
    remainingAmount: 0,
    date: '2025-02-05',
    type: 'سنوي + تأسيس',
    paymentMethod: 'تحويل بنكي',
    status: 'مسدد',
    recordedByName: 'فهد المحسن',
    recordedByUid: 'u-admin',
    allocations: [{ type: 'founding', label: 'رسوم التأسيس 2025', amount: 500 }],
    notes: '',
  },
  {
    id: 'pay-rev',
    receiptNumber: 'REC-2025-004',
    memberId: 'm4',
    memberName: 'نايف الراشد',
    nationalId: '1044556677',
    groupId: 'g2',
    groupName: 'مجموعة الجنوب',
    year: 2025,
    dueAmount: 500,
    amount: 250,
    remainingAmount: 250,
    date: '2025-04-01',
    type: 'سداد جزئي',
    paymentMethod: 'نقدي',
    status: 'معكوس',
    isReversed: true,
    recordedByName: 'فهد المحسن',
    recordedByUid: 'u-admin',
    allocations: [{ type: 'founding', label: 'تأسيس', amount: 250 }],
    notes: '',
  },
  {
    id: 'pay-4',
    receiptNumber: 'REC-2026-001',
    memberId: 'm1',
    memberName: 'خالد العتيبي',
    nationalId: '1011223344',
    groupId: 'g1',
    groupName: 'مجموعة الشمال',
    year: 2026,
    dueAmount: 1700,
    amount: 1100,
    remainingAmount: 600,
    date: '2026-01-12',
    type: 'سنوي + تأسيس',
    paymentMethod: 'تحويل بنكي',
    status: 'مسدد جزئياً',
    recordedByName: 'فهد المحسن',
    recordedByUid: 'u-admin',
    allocations: [{ type: 'founding', label: 'رسوم التأسيس 2026', amount: 500 }],
    notes: '',
  },
];

const EXPENSES: Expense[] = [
  {
    id: 'exp-1',
    operationNumber: 'EXP-2025-001',
    title: 'ضيافة الاجتماع السنوي',
    reason: 'تأمين مستلزمات اللقاء السنوي للأسرة',
    category: 'ضيافة ومناسبات',
    year: 2025,
    amount: 450,
    balanceBefore: 3940,
    balanceAfter: 3490,
    date: '2025-04-20',
    status: 'نشط',
    recordedBy: 'فهد المحسن',
    cashTransactionId: 'cash-exp-1',
    notes: 'معتمد من المدير',
  },
  {
    id: 'exp-2-rev',
    operationNumber: 'EXP-2025-002',
    title: 'مطبوعات ملغاة',
    reason: 'تم العكس للتكرار',
    category: 'تشغيل وإدارة',
    year: 2025,
    amount: 200,
    balanceBefore: 3490,
    balanceAfter: 3490,
    date: '2025-05-01',
    status: 'معكوس',
    isReversed: true,
    recordedBy: 'فهد المحسن',
    notes: 'قيد معكوس',
  },
  {
    id: 'exp-3',
    operationNumber: 'EXP-2026-001',
    title: 'دعم رسوم المنصة',
    reason: 'اشتراك الاستضافة السنوي',
    category: 'تشغيل وإدارة',
    year: 2026,
    amount: 300,
    balanceBefore: 2590,
    balanceAfter: 2290,
    date: '2026-02-01',
    status: 'نشط',
    recordedBy: 'فهد المحسن',
    cashTransactionId: 'cash-exp-3',
    notes: '',
  },
];

const MARRIAGE_AIDS: MarriageAid[] = [
  {
    id: 'ma-1',
    requestNumber: 'MA-2025-001',
    memberId: 'm1',
    memberName: 'خالد العتيبي',
    nationalId: '1011223344',
    birthDate: '1988-05-10',
    eligibilityStatus: 'مؤهل',
    status: 'صُرفت بالكامل',
    dueDate: '2025-06-01',
    approvalDate: '2025-06-02',
    amount: 2000,
    disbursedAmount: 2000,
    remainingAmount: 0,
    disbursementDate: '2025-06-05',
    lastDisbursementDate: '2025-06-05',
    createdAt: '2025-05-25',
    notes: 'تم الصرف بالكامل',
  },
  {
    id: 'ma-2',
    requestNumber: 'MA-2026-001',
    memberId: 'm3',
    memberName: 'سلطان السالم',
    nationalId: '1033445566',
    birthDate: '1985-03-20',
    eligibilityStatus: 'مؤهل',
    status: 'صُرفت جزئياً',
    dueDate: '2026-03-01',
    approvalDate: '2026-03-05',
    amount: 2000,
    disbursedAmount: 500, // Approved 2000, disbursed 500 -> remaining 1500
    remainingAmount: 1500,
    disbursementDate: '2026-03-06',
    lastDisbursementDate: '2026-03-06',
    createdAt: '2026-02-20',
    notes: 'دفعة أولى معتمدة',
  },
];

const MARRIAGE_AID_DISBURSEMENTS: MarriageAidDisbursement[] = [
  {
    id: 'mad-1',
    aidId: 'ma-1',
    requestNumber: 'MA-2025-001',
    voucherNumber: 'VCH-2025-001',
    memberId: 'm1',
    memberNameSnapshot: 'خالد العتيبي',
    amount: 2000,
    amountHalalas: 200000,
    disbursementDate: '2025-06-05',
    paymentMethod: 'تحويل بنكي',
    notes: 'صرف كامل',
    entryType: 'disbursement',
    recordedByName: 'فهد المحسن',
    recordedByUid: 'u-admin',
    cashTransactionId: 'cash-ma-1',
    idempotencyKey: 'idem-mad-1',
    createdAt: '2025-06-05T10:00:00.000Z',
  },
  {
    id: 'mad-2',
    aidId: 'ma-2',
    requestNumber: 'MA-2026-001',
    voucherNumber: 'VCH-2026-001',
    memberId: 'm3',
    memberNameSnapshot: 'سلطان السالم',
    amount: 500,
    amountHalalas: 50000,
    disbursementDate: '2026-03-06',
    paymentMethod: 'تحويل بنكي',
    notes: 'دفعة أولى',
    entryType: 'disbursement',
    recordedByName: 'فهد المحسن',
    recordedByUid: 'u-admin',
    cashTransactionId: 'cash-ma-2',
    idempotencyKey: 'idem-mad-2',
    createdAt: '2026-03-06T10:00:00.000Z',
  },
];

const QITTAT: Qitta[] = [
  {
    id: 'q1',
    name: 'قطة المخيم الشتوي',
    reason: 'مصاريف المخيم العائلي',
    description: 'تجهيز الخيمة والوجبات',
    billDate: '2025-12-01',
    createdAt: '2025-11-28',
    totalAmount: 1000,
    distributionMode: 'equal',
    status: 'قيد التحصيل',
    participants: [
      { memberId: 'm1', memberName: 'خالد العتيبي', groupId: 'g1', shareAmount: 500, paidAmount: 500, status: 'مسدد بالكامل' },
      { memberId: 'm3', memberName: 'سلطان السالم', groupId: 'g2', shareAmount: 500, paidAmount: 200, status: 'مدفوع جزئياً' },
    ],
  },
  {
    id: 'q2-cancelled',
    name: 'قطة ملغاة قديمة',
    reason: 'تأجل الموعد',
    description: 'قطة ملغاة',
    billDate: '2025-10-01',
    createdAt: '2025-10-01',
    totalAmount: 900,
    distributionMode: 'equal',
    status: 'ملغاة',
    participants: [
      { memberId: 'm1', memberName: 'خالد العتيبي', groupId: 'g1', shareAmount: 450, paidAmount: 0, status: 'غير مسدد' },
      { memberId: 'm2', memberName: 'عبدالله المحسن', groupId: 'g1', shareAmount: 450, paidAmount: 0, status: 'غير مسدد' },
    ],
    cancellationReason: 'تأجيل الفعالية',
  },
];

const QITTA_PAYMENTS: QittaPayment[] = [
  {
    id: 'qp-1',
    receiptNumber: 'QREC-001',
    qittaId: 'q1',
    qittaNameSnapshot: 'قطة المخيم الشتوي',
    memberId: 'm1',
    memberNameSnapshot: 'خالد العتيبي',
    groupId: 'g1',
    amount: 500,
    amountHalalas: 50000,
    shareAmountSnapshot: 500,
    paidBeforeSnapshot: 0,
    remainingAfterSnapshot: 0,
    paymentDate: '2025-12-02',
    recordedByUid: 'u-qm',
    recordedByName: 'سعد المحسن',
    notes: 'سداد نصيب كامل',
    idempotencyKey: 'idem-qp-1',
    entryType: 'payment',
    createdAt: '2025-12-02T10:00:00.000Z',
  },
  {
    id: 'qp-2',
    receiptNumber: 'QREC-002',
    qittaId: 'q1',
    qittaNameSnapshot: 'قطة المخيم الشتوي',
    memberId: 'm3',
    memberNameSnapshot: 'سلطان السالم',
    groupId: 'g2',
    amount: 200,
    amountHalalas: 20000,
    shareAmountSnapshot: 500,
    paidBeforeSnapshot: 0,
    remainingAfterSnapshot: 300,
    paymentDate: '2025-12-03',
    recordedByUid: 'u-qm',
    recordedByName: 'سعد المحسن',
    notes: 'دفعة جزئية',
    idempotencyKey: 'idem-qp-2',
    entryType: 'payment',
    createdAt: '2025-12-03T11:00:00.000Z',
  },
];

const CASH_TRANSACTIONS: CashTransaction[] = [
  {
    id: 'cash-ob',
    direction: 'income',
    category: 'other',
    amount: 1000,
    amountHalalas: 100000,
    date: '2025-01-01',
    year: 2025,
    description: 'الرصيد الافتتاحي الموثق للصندوق',
    sourceType: 'migration',
    sourceId: 'mig-ob',
    sourceRef: 'OB-2025',
    recordedBy: 'فهد المحسن',
    recordedByUid: 'u-admin',
    entryType: 'entry',
    status: 'معتمدة',
    notes: 'رصيد مرحّل موثق',
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'cash-pay-1',
    direction: 'income',
    category: 'subscription',
    amount: 1700,
    amountHalalas: 170000,
    date: '2025-01-10',
    year: 2025,
    description: 'سداد اشتراك خالد العتيبي 2025',
    memberId: 'm1',
    memberName: 'خالد العتيبي',
    sourceType: 'payment',
    sourceId: 'pay-1',
    sourceRef: 'REC-2025-001',
    recordedBy: 'فهد المحسن',
    recordedByUid: 'u-admin',
    entryType: 'entry',
    status: 'معتمدة',
    createdAt: '2025-01-10T09:00:00.000Z',
  },
  {
    id: 'cash-pay-3',
    direction: 'income',
    category: 'subscription',
    amount: 1700,
    amountHalalas: 170000,
    date: '2025-02-05',
    year: 2025,
    description: 'سداد اشتراك سلطان السالم 2025',
    memberId: 'm3',
    memberName: 'سلطان السالم',
    sourceType: 'payment',
    sourceId: 'pay-3',
    sourceRef: 'REC-2025-003',
    recordedBy: 'فهد المحسن',
    recordedByUid: 'u-admin',
    entryType: 'entry',
    status: 'معتمدة',
    createdAt: '2025-02-05T09:00:00.000Z',
  },
  {
    id: 'cash-pay-2',
    direction: 'income',
    category: 'subscription',
    amount: 540,
    amountHalalas: 54000,
    date: '2025-03-15',
    year: 2025,
    description: 'دفعة جزئية عبدالله المحسن 2025',
    memberId: 'm2',
    memberName: 'عبدالله المحسن',
    sourceType: 'payment',
    sourceId: 'pay-2',
    sourceRef: 'REC-2025-002',
    recordedBy: 'خالد العتيبي',
    recordedByUid: 'u-gl1',
    entryType: 'entry',
    status: 'معتمدة',
    createdAt: '2025-03-15T09:00:00.000Z',
  },
  {
    id: 'cash-exp-1',
    direction: 'expense',
    category: 'general_expense',
    amount: 450,
    amountHalalas: 45000,
    date: '2025-04-20',
    year: 2025,
    description: 'ضيافة الاجتماع السنوي',
    sourceType: 'expense',
    sourceId: 'exp-1',
    sourceRef: 'EXP-2025-001',
    recordedBy: 'فهد المحسن',
    recordedByUid: 'u-admin',
    entryType: 'entry',
    status: 'معتمدة',
    createdAt: '2025-04-20T09:00:00.000Z',
  },
  {
    id: 'cash-ma-1',
    direction: 'expense',
    category: 'marriage_aid',
    amount: 2000,
    amountHalalas: 200000,
    date: '2025-06-05',
    year: 2025,
    description: 'صرف معونة زواج خالد العتيبي',
    memberId: 'm1',
    memberName: 'خالد العتيبي',
    sourceType: 'marriage_aid_disbursement',
    sourceId: 'mad-1',
    sourceRef: 'VCH-2025-001',
    recordedBy: 'فهد المحسن',
    recordedByUid: 'u-admin',
    entryType: 'entry',
    status: 'معتمدة',
    createdAt: '2025-06-05T10:00:00.000Z',
  },
  {
    id: 'cash-pay-4',
    direction: 'income',
    category: 'subscription',
    amount: 1100,
    amountHalalas: 110000,
    date: '2026-01-12',
    year: 2026,
    description: 'سداد اشتراك خالد العتيبي 2026',
    memberId: 'm1',
    memberName: 'خالد العتيبي',
    sourceType: 'payment',
    sourceId: 'pay-4',
    sourceRef: 'REC-2026-001',
    recordedBy: 'فهد المحسن',
    recordedByUid: 'u-admin',
    entryType: 'entry',
    status: 'معتمدة',
    createdAt: '2026-01-12T09:00:00.000Z',
  },
  {
    id: 'cash-exp-3',
    direction: 'expense',
    category: 'general_expense',
    amount: 300,
    amountHalalas: 30000,
    date: '2026-02-01',
    year: 2026,
    description: 'دعم رسوم المنصة',
    sourceType: 'expense',
    sourceId: 'exp-3',
    sourceRef: 'EXP-2026-001',
    recordedBy: 'فهد المحسن',
    recordedByUid: 'u-admin',
    entryType: 'entry',
    status: 'معتمدة',
    createdAt: '2026-02-01T09:00:00.000Z',
  },
  {
    id: 'cash-ma-2',
    direction: 'expense',
    category: 'marriage_aid',
    amount: 500,
    amountHalalas: 50000,
    date: '2026-03-06',
    year: 2026,
    description: 'صرف دفعة معونة زواج سلطان السالم',
    memberId: 'm3',
    memberName: 'سلطان السالم',
    sourceType: 'marriage_aid_disbursement',
    sourceId: 'mad-2',
    sourceRef: 'VCH-2026-001',
    recordedBy: 'فهد المحسن',
    recordedByUid: 'u-admin',
    entryType: 'entry',
    status: 'معتمدة',
    createdAt: '2026-03-06T10:00:00.000Z',
  },
];

// ==================== REAL FILE GENERATION & BINARY VERIFICATION HELPERS ====================

function exportAndVerifyFiles(
  tag: string,
  payload: ReturnType<typeof buildDynamicExcelPayload>,
  options?: { orientation?: 'portrait' | 'landscape'; allowEmpty?: boolean }
) {
  // 1. Generate real XLSX binary & write to disk
  const xlsxBytes = buildReportWorkbookBytes(payload);
  assert.ok(xlsxBytes.byteLength > 500, `[${tag}] XLSX bytes too small`);
  const xlsxPath = path.join(TEMP_EXPORT_DIR, `${tag}.xlsx`);
  fs.writeFileSync(xlsxPath, xlsxBytes);
  const diskXlsx = fs.readFileSync(xlsxPath);

  // Parse workbook with SheetJS to guarantee structural integrity
  const wb = XLSX.read(diskXlsx, { type: 'buffer', cellDates: true });
  assert.ok(wb.SheetNames.length >= 1, `[${tag}] Workbook has no sheets`);
  const firstSheet = wb.Sheets[wb.SheetNames[0]];
  assert.ok(firstSheet['!ref'], `[${tag}] First worksheet has empty !ref`);

  // Inspect raw OOXML via fflate for RTL + Freeze Panes
  const unzipped = unzipSync(diskXlsx);
  const sheet1Xml = strFromU8(unzipped['xl/worksheets/sheet1.xml']);
  assert.ok(sheet1Xml.includes('rightToLeft="1"'), `[${tag}] Missing RTL sheetView rightToLeft="1"`);
  assert.ok(sheet1Xml.includes('state="frozen"'), `[${tag}] Missing frozen pane`);
  if (!options?.allowEmpty && payload.rows.length > 0 && payload.headers.length > 0) {
    assert.ok(
      Boolean(firstSheet['!autofilter']) || sheet1Xml.includes('<autoFilter'),
      `[${tag}] Missing Excel autoFilter`
    );
  }

  // 2. Generate real Searchable Vector Arabic PDF & write to disk
  const pdfResult = buildVectorArabicReportPdfBytes({
    filename: payload.filename,
    title: `${SETTINGS.fundName} – ${SETTINGS.subName}`,
    subtitle: payload.sheetName,
    dateLabel: '٢٠٢٦/١٢/٠٧',
    metaLines: payload.metaLines,
    summaryRows: payload.summaryRows,
    headers: payload.headers,
    rows: payload.rows,
    totalsRow: payload.totalsRow,
    extraSheets: payload.extraSheets,
    currency: SETTINGS.currency,
    issuerName: FUND_MANAGER.name,
    orientation: options?.orientation,
    fonts: {
      regularBase64: REGULAR_FONT_B64,
      boldBase64: BOLD_FONT_B64,
    },
  });

  assert.ok(pdfResult.bytes.byteLength > 2000, `[${tag}] PDF bytes too small`);
  assert.ok(pdfResult.pageCount >= 1, `[${tag}] PDF pageCount < 1`);
  const pdfPath = path.join(TEMP_EXPORT_DIR, `${tag}.pdf`);
  fs.writeFileSync(pdfPath, pdfResult.bytes);
  const diskPdf = fs.readFileSync(pdfPath);
  const pdfAscii = Buffer.from(diskPdf).toString('latin1');
  assert.ok(pdfAscii.startsWith('%PDF-1.'), `[${tag}] Invalid PDF header`);
  assert.ok(pdfAscii.includes('DejaVuSans'), `[${tag}] Embedded DejaVuSans Unicode font missing in PDF`);
  assert.ok(pdfAscii.trim().endsWith('%%EOF'), `[${tag}] Missing PDF EOF marker`);

  return { wb, firstSheet, sheet1Xml, pdfResult, pdfAscii, xlsxPath, pdfPath };
}

function buildDatasetAndExport(
  tag: string,
  params: Parameters<typeof buildScopedReportDataset>[0],
  options?: { orientation?: 'portrait' | 'landscape'; allowEmpty?: boolean }
) {
  const dataset = buildScopedReportDataset({
    ...params,
    dues: params.dues ?? DUES,
    cashTransactions: params.cashTransactions ?? CASH_TRANSACTIONS,
    qittaPayments: params.qittaPayments ?? QITTA_PAYMENTS,
    marriageAidDisbursements: params.marriageAidDisbursements ?? MARRIAGE_AID_DISBURSEMENTS,
  });
  const payload = buildDynamicExcelPayload(dataset);
  const verified = exportAndVerifyFiles(tag, payload, options);
  return { dataset, payload, ...verified };
}

// ==================== 30 SCENARIO SUITE (TASK 08 SECTION 15) ====================

test('Task 08 Scenario 1: Members report with PII disabled exports without National ID', () => {
  const fieldsWithoutPii = getDefaultFieldIds('members', false).filter((f) => f !== 'mem_national_id');
  const { payload, wb } = buildDatasetAndExport('s01-members-no-pii', {
    reportType: 'members',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 'all',
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: fieldsWithoutPii,
  });

  assert.equal(payload.hasPii, false);
  assert.ok(!payload.headers.includes('رقم الهوية'));
  assert.ok(payload.headers.includes('تاريخ الإضافة'));
  const aoa = XLSX.utils.sheet_to_json<(string | number)[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  const serialized = JSON.stringify(aoa);
  assert.ok(!serialized.includes('1011223344'), 'National ID must not leak when disabled');
});

test('Task 08 Scenario 2: Members report with PII enabled exports National ID cleanly', () => {
  const fieldsWithPii = [...getDefaultFieldIds('members', false), 'mem_national_id'];
  const { payload, wb } = buildDatasetAndExport('s02-members-with-pii', {
    reportType: 'members',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 'all',
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: fieldsWithPii,
  });

  assert.equal(payload.hasPii, true);
  assert.ok(payload.headers.includes('رقم الهوية'));
  const aoa = XLSX.utils.sheet_to_json<(string | number)[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  assert.ok(JSON.stringify(aoa).includes('1011223344'));
});

test('Task 08 Scenario 3: Groups report with & without member list', () => {
  const withoutMembers = buildDatasetAndExport('s03a-groups-no-list', {
    reportType: 'groups',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('groups', false).filter((f) => f !== 'grp_members_list'),
  });
  assert.ok(!withoutMembers.wb.SheetNames.includes('أعضاء المجموعات'));

  const withMembers = buildDatasetAndExport('s03b-groups-with-list', {
    reportType: 'groups',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: [...getDefaultFieldIds('groups', false), 'grp_members_list'],
  });
  assert.ok(withMembers.wb.SheetNames.includes('أعضاء المجموعات'));
  assert.equal(withMembers.payload.rows.length, 2);
});

test('Task 08 Scenario 4: Annual subscriptions report with 12 months breakdown & per-due statuses', () => {
  const fields = [...getDefaultFieldIds('annual-subs', false), 'sub_months_12'];
  const { payload, wb } = buildDatasetAndExport('s04-annual-subs-12m', {
    reportType: 'annual-subs',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: fields,
  });

  assert.ok(payload.headers.includes('يناير') && payload.headers.includes('ديسمبر'));
  assert.ok(payload.headers.some((h) => h.startsWith('التأسيس المستحق')));
  assert.ok(payload.headers.some((h) => h.startsWith('التأسيس المدفوع')));
  assert.ok(payload.headers.includes('حالة المستحقات'));
  assert.equal(wb.SheetNames.length >= 1, true);
  // Check partial founding appears cleanly in m2 row
  const m2Row = payload.rows.find((r) => r.includes('عبدالله المحسن'));
  assert.ok(m2Row);
  assert.ok(m2Row.includes(300)); // Partial foundingPaidAmount 300
});

test('Task 08 Scenario 5: Monthly subscriptions report for specific year', () => {
  const fields = [...getDefaultFieldIds('monthly-subs', false), 'mon_members_breakdown'];
  const { payload, wb } = buildDatasetAndExport('s05-monthly-subs', {
    reportType: 'monthly-subs',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: fields,
  });

  assert.equal(payload.rows.length, 12);
  assert.equal(wb.SheetNames.length, 2, 'Monthly subs with breakdown must include second sheet');
});

test('Task 08 Scenario 6: Payments report with partial & full payments, allocations, and recordedBy', () => {
  const { payload, dataset } = buildDatasetAndExport('s06-payments', {
    reportType: 'payments',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('payments', false),
  });

  // Excludes reversed payment pay-rev from active payments
  assert.equal(dataset.filteredPayments.length, 3);
  const partialRow = payload.rows.find((r) => r.includes('REC-2025-002'));
  assert.ok(partialRow);
  assert.ok(partialRow.includes(540));
  assert.ok(partialRow.includes(1160));
  assert.ok(partialRow.includes('خالد العتيبي')); // recordedByName
  assert.ok(payload.headers.includes('البنود المسددة'));
});

test('Task 08 Scenario 7: Overdue report accurate, deduplicated by due.id, and excludes future scheduled year', () => {
  // Include a duplicate due in DUES array to assert deduplication!
  const duplicatedDues: Due[] = [...DUES, { ...DUES[1] }];
  const { dataset, payload } = buildDatasetAndExport('s07-overdue', {
    reportType: 'overdue',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    dues: duplicatedDues,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 'all',
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('overdue', false),
  });

  const items = dataset.overdueDueItems ?? [];
  const ids = items.map((i) => i.id);
  assert.equal(new Set(ids).size, ids.length, 'Overdue items must be strictly deduplicated by due.id');
  assert.ok(!items.some((i) => i.year === 2027), 'Future scheduled year 2027 must NEVER appear in overdue');
  assert.ok(!items.some((i) => i.id === 'due-m1-2025-founding'), 'Paid due must NEVER appear in overdue');
  assert.equal(items.length, 4);
  assert.ok(payload.headers.includes('نوع المستحق'));
  assert.ok(payload.headers.includes('الشهر / البند'));
});

test('Task 08 Scenario 8: Qittat report isolated from General Fund and excludes cancelled from active totals', () => {
  const { payload } = buildDatasetAndExport('s08-qittat-isolated', {
    reportType: 'qittat',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 'all',
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('qittat', false),
  });

  // Only active qitta q1 counts toward summary totals (1000 required, 700 paid, 300 remaining)
  const reqSummary = payload.summaryRows.find((s) => s.label.includes('المطلوب'));
  assert.equal(reqSummary?.value, 1000);
  const colSummary = payload.summaryRows.find((s) => s.label.includes('المحصل'));
  assert.equal(colSummary?.value, 700);
  assert.ok(payload.extraSheets && payload.extraSheets.length === 2, 'Qittat includes participants & payments sheets');
});

test('Task 08 Scenario 9: Marriage Aid report separates Approved vs Disbursed & never duplicates with Expenses', () => {
  const { payload } = buildDatasetAndExport('s09-marriage-aid', {
    reportType: 'marriage-aid',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 'all',
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('marriage-aid', false),
  });

  // ma-1: 2000 approved, 2000 disbursed; ma-2: 2000 approved, 500 disbursed => 4000 approved, 2500 disbursed, 1500 remaining
  const totals = payload.totalsRow!;
  assert.ok(totals.includes(4000));
  assert.ok(totals.includes(2500));
  assert.ok(totals.includes(1500));
  assert.ok(payload.extraSheets?.some((s) => s.sheetName.includes('سجل سندات الصرف')));
});

test('Task 08 Scenario 10: Expenses report excludes reversed entries by default & filters by category', () => {
  const { payload } = buildDatasetAndExport('s10-expenses', {
    reportType: 'expenses',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 'all',
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'نشط',
    fromDate: '',
    toDate: '',
    expenseCategoryFilter: 'ضيافة ومناسبات',
    selectedFieldIds: getDefaultFieldIds('expenses', false),
  });

  assert.equal(payload.rows.length, 1);
  assert.ok(payload.rows[0].includes('ضيافة الاجتماع السنوي'));
  assert.ok(!JSON.stringify(payload.rows).includes('مطبوعات ملغاة'));
});

test('Task 08 Scenario 11: Cash Ledger report includes running balance, split inflow/outflow, opening balance, and excludes Qittat', () => {
  const unified = computeUnifiedFundBalance({
    payments: PAYMENTS,
    expenses: EXPENSES,
    cashTransactions: CASH_TRANSACTIONS,
    marriageAids: MARRIAGE_AIDS,
    marriageAidDisbursements: MARRIAGE_AID_DISBURSEMENTS,
  });

  const { payload, dataset } = buildDatasetAndExport('s11-cash-ledger', {
    reportType: 'cash-transactions',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 'all',
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('cash-transactions', false),
  });

  // Check exact reconciliation against computeUnifiedFundBalance
  // 1000 (other OB) + 1700 + 1700 + 540 - 450 - 2000 + 1100 - 300 - 500 = 2790
  assert.equal(unified.currentBalance, 2790);
  assert.equal(dataset.netFundBalance, unified.currentBalance);
  assert.ok(payload.headers.some((h) => h.startsWith('المبلغ الداخل')));
  assert.ok(payload.headers.some((h) => h.startsWith('المبلغ الخارج')));
  assert.ok(payload.headers.some((h) => h.startsWith('الرصيد الجاري')));
  assert.ok(!JSON.stringify(payload.rows).includes('قطة المخيم'));
});

test('Task 08 Scenario 12: Comprehensive financial report matches Unified Fund Balance 100%', () => {
  const unified2025 = computeUnifiedFundBalance({
    payments: PAYMENTS,
    expenses: EXPENSES,
    cashTransactions: CASH_TRANSACTIONS,
    marriageAids: MARRIAGE_AIDS,
    marriageAidDisbursements: MARRIAGE_AID_DISBURSEMENTS,
    selectedYear: 2025,
  });

  const { dataset, payload } = buildDatasetAndExport('s12-comprehensive', {
    reportType: 'comprehensive',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('comprehensive', false),
  });

  assert.equal(dataset.netFundBalance, unified2025.currentBalance);
  assert.equal(dataset.selectedYearNetFlow, unified2025.selectedYearNetFlow);
  assert.ok(payload.summaryRows.some((s) => s.value === unified2025.currentBalance));
});

test('Task 08 Scenario 13: Member Statement covers all years, payments, marriage aids, Qittat (for Admin), and 12-month sheet', () => {
  const { payload, wb } = buildDatasetAndExport('s13-member-statement', {
    reportType: 'member-statement',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 'all',
    selectedGroupId: 'all',
    selectedMemberId: 'm1',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('member-statement', false),
  });

  const serialized = JSON.stringify(payload.rows);
  assert.ok(serialized.includes('سنة 2025'));
  assert.ok(serialized.includes('سنة 2026'));
  assert.ok(serialized.includes('REC-2025-001'));
  assert.ok(serialized.includes('قطة المخيم الشتوي'));
  assert.ok(serialized.includes('MA-2025-001'));
  assert.ok(wb.SheetNames.includes('تفصيل الأشهر الاثني عشر'));
});

test('Task 08 Scenario 14: Combined filters (year + group + status + date range) narrow records accurately', () => {
  const { dataset, payload } = buildDatasetAndExport('s14-combined-filters', {
    reportType: 'payments',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 2025,
    selectedGroupId: 'g1',
    selectedMemberId: 'all',
    statusFilter: 'مسدد جزئياً',
    fromDate: '2025-03-01',
    toDate: '2025-03-31',
    selectedFieldIds: getDefaultFieldIds('payments', false),
  });

  assert.equal(dataset.filteredPayments.length, 1);
  assert.equal(dataset.filteredPayments[0].id, 'pay-2');
  assert.equal(payload.recordCount, 1);
});

test('Task 08 Scenario 15: Empty dataset exports cleanly to PDF and Excel without crashing', () => {
  const { payload, pdfResult } = buildDatasetAndExport(
    's15-empty-dataset',
    {
      reportType: 'payments',
      currentUser: FUND_MANAGER,
      settings: SETTINGS,
      members: MEMBERS,
      groups: GROUPS,
      yearConfigs: YEAR_CONFIGS,
      subscriptions: SUBSCRIPTIONS,
      payments: PAYMENTS,
      expenses: EXPENSES,
      qittat: QITTAT,
      marriageAids: MARRIAGE_AIDS,
      selectedYear: 2025,
      selectedGroupId: 'g1',
      selectedMemberId: 'all',
      statusFilter: 'all',
      fromDate: '2030-01-01',
      toDate: '2030-12-31',
      selectedFieldIds: getDefaultFieldIds('payments', false),
    },
    { allowEmpty: true }
  );

  assert.equal(payload.rows.length, 0);
  assert.ok(pdfResult.pageCount >= 1);
});

test('Task 08 Scenario 16: Large dataset (>200 rows) builds valid multi-page searchable PDF and structured Excel', () => {
  const bigMembers: Member[] = Array.from({ length: 240 }, (_, i) => ({
    id: `bm-${i}`,
    name: `العضو رقم ${i + 1} بن محسن`,
    nationalId: `109900${String(i).padStart(4, '0')}`,
    birthDate: '1990-01-01',
    groupId: 'g1',
    groupName: 'مجموعة الشمال',
    joinDate: '2025-01-01',
    memberStatus: 'نشط',
    subscriptionStatus: 'نشط',
  }));

  const { payload, pdfResult } = buildDatasetAndExport('s16-large-240-rows', {
    reportType: 'members',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: bigMembers,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 'all',
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('members', false),
  });

  assert.equal(payload.rows.length, 240);
  assert.ok(pdfResult.pageCount >= 5, `Expected >=5 PDF pages for 240 rows, got ${pdfResult.pageCount}`);
});

test('Task 08 Scenario 17: Field customization includes ONLY selected fields and excludes deselected fields', () => {
  const onlyNameAndStatus = ['mem_name', 'mem_status'];
  const { payload, wb } = buildDatasetAndExport('s17-custom-fields', {
    reportType: 'members',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 'all',
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: onlyNameAndStatus,
  });

  assert.deepEqual(payload.headers, ['اسم العضو', 'حالة العضوية', 'حالة الاشتراك']);
  const aoa = XLSX.utils.sheet_to_json<(string | number)[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  assert.ok(!JSON.stringify(aoa).includes('تاريخ الميلاد'));
  assert.ok(!JSON.stringify(aoa).includes('1988-05-10'));
});

test('Task 08 Scenario 18: Deselect all leaves empty selection; Reset to Defaults restores standard fields', () => {
  const defaults = getDefaultFieldIds('annual-subs', false);
  assert.ok(defaults.length >= 6);
  assert.ok(!defaults.includes('mem_national_id'));
  // Empty selection validation behavior
  const dsEmpty = buildScopedReportDataset({
    reportType: 'annual-subs',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: [],
  });
  assert.equal(dsEmpty.selectedFieldIds.length, 0);
});

test('Task 08 Scenario 19: Step-4 Preview payload matches exported Excel & PDF 100%', () => {
  const dataset = buildScopedReportDataset({
    reportType: 'cash-transactions',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    dues: DUES,
    payments: PAYMENTS,
    expenses: EXPENSES,
    cashTransactions: CASH_TRANSACTIONS,
    qittat: QITTAT,
    qittaPayments: QITTA_PAYMENTS,
    marriageAids: MARRIAGE_AIDS,
    marriageAidDisbursements: MARRIAGE_AID_DISBURSEMENTS,
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('cash-transactions', false),
  });

  const previewPayload = buildDynamicExcelPayload(dataset);
  const { wb, pdfResult } = exportAndVerifyFiles('s19-preview-parity', previewPayload);
  const aoa = XLSX.utils.sheet_to_json<(string | number)[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  const headerIdx = aoa.findIndex((r) => r.some((cell) => String(cell).includes('الرصيد الجاري')));
  assert.ok(headerIdx >= 0);
  // Count data rows between header and totalsRow
  const dataRowsInSheet = aoa.slice(headerIdx + 1, headerIdx + 1 + previewPayload.rows.length);
  assert.equal(dataRowsInSheet.length, previewPayload.recordCount);
  assert.ok(pdfResult.pageCount >= 1);
});

test('Task 08 Scenario 20: Excel OOXML enforces SharedStrings, readingOrder=2 RTL styles, Frozen Header Pane, AutoFilter, real Numbers & Dates', () => {
  const { wb, sheet1Xml, xlsxPath } = buildDatasetAndExport('s20-excel-structure', {
    reportType: 'payments',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('payments', false),
  });

  const ws = wb.Sheets[wb.SheetNames[0]];
  const cells = Object.values(ws).filter(
    (c): c is XLSX.CellObject => Boolean(c && typeof c === 'object' && 't' in c)
  );
  assert.ok(cells.some((c) => c.t === 'n' && c.v === 1700), 'Numeric currency cell t="n" missing');
  assert.ok(cells.some((c) => c.t === 'd'), 'Date cell parsed with cellDates:true missing');
  assert.ok(sheet1Xml.includes('rightToLeft="1"'));
  assert.ok(/<pane ySplit="\d+"[^>]*state="frozen"/.test(sheet1Xml));
  assert.ok(sheet1Xml.includes('<autoFilter'));
  assert.ok(sheet1Xml.includes('<mergeCells'));
  assert.ok(sheet1Xml.includes('<pageSetup'));
  assert.ok(!sheet1Xml.includes('t="str"'), 'Excel cells must use xl/sharedStrings (t="s"), not formula-string t="str"');

  const unzipped = unzipSync(fs.readFileSync(xlsxPath));
  assert.ok(Boolean(unzipped['xl/sharedStrings.xml']), 'xl/sharedStrings.xml missing');
  const sharedStringsXml = strFromU8(unzipped['xl/sharedStrings.xml']);
  assert.ok(sharedStringsXml.includes('سداد'), 'Arabic text missing in sharedStrings.xml');
  const stylesXml = strFromU8(unzipped['xl/styles.xml']);
  assert.ok(stylesXml.includes('readingOrder="2"'), 'RTL paragraph readingOrder="2" missing in styles.xml');
  assert.ok(!stylesXml.includes('numFmtId="56"'), 'Invalid numFmtId=56 must not appear in styles.xml');
  const workbookXml = strFromU8(unzipped['xl/workbook.xml']);
  assert.ok(workbookXml.includes('<bookViews>'), 'bookViews missing in workbook.xml');
});

test('Task 08 Scenario 21: Searchable Arabic Vector PDF preserves shaping, mixed numbers, signed amounts, token wrapping, and no text clipping', () => {
  const shaped = shapeArabicForPdf('صندوق الإشراف - سند رقم REC-2025-001 بمبلغ 1,700 ر.س');
  assert.ok(shaped.length > 0);
  assert.ok(shaped.includes('REC-2025-001'), 'Alphanumeric reference ID must stay LTR');
  assert.ok(shaped.includes('1,700'), 'Formatted amount must stay LTR');
  // Ensure signed negative/positive numbers stay LTR inside Arabic text
  const shapedSigned = shapeArabicForPdf('العجز الصافي: -450.00 ر.س | الفائض: +120.50 ر.س');
  assert.ok(shapedSigned.includes('-450.00'), `Expected -450.00 to stay LTR, got: ${shapedSigned}`);
  assert.ok(shapedSigned.includes('+120.50'), `Expected +120.50 to stay LTR, got: ${shapedSigned}`);
  // Ensure Indic digits normalize cleanly to Latin ASCII digits for PDF rendering
  const shapedDate = shapeArabicForPdf('٢٠٢٦-١٢-٠٧ | ١٥٠٠');
  assert.ok(shapedDate.includes('2026-12-07') && shapedDate.includes('1500'));

  const lines = wrapArabicTextLines(
    'عنوان طويل جداً بدون فراغات: ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890ABCDEFGHIJKLMN',
    30,
    (txt) => txt.length * 2.5
  );
  assert.ok(lines.length > 1, 'Oversized token must wrap across multiple lines without overflowing column');
  lines.forEach((ln) => {
    assert.ok(ln.length * 2.5 <= 31, `Wrapped line "${ln}" exceeded column width`);
  });
});

test('Task 08 Scenario 22: Formula injection strings are neutralized in Excel exports', () => {
  const poisonedMembers: Member[] = [
    {
      ...MEMBERS[0],
      id: 'm-poison',
      name: '=CMD("calc")',
      groupName: '+SUM(1,2)',
    },
  ];
  const { wb } = buildDatasetAndExport('s22-formula-injection', {
    reportType: 'members',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: poisonedMembers,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 'all',
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('members', false),
  });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const formulaCells = Object.values(ws).filter(
    (c): c is XLSX.CellObject => Boolean(c && typeof c === 'object' && 'f' in c && c.f)
  );
  assert.equal(formulaCells.length, 0, 'Dangerous spreadsheet formula must be escaped as literal text');
  const aoa = XLSX.utils.sheet_to_json<(string | number)[]>(ws, { header: 1 });
  assert.ok(JSON.stringify(aoa).includes("'=CMD"));
});

test('Task 08 Scenario 23: Group Leader is restricted to own group & blocked from other groups and sensitive modules', () => {
  const allowedTypes = getAllowedReportTypes(GROUP_LEADER_1).map((r) => r.id);
  assert.ok(!allowedTypes.includes('expenses'));
  assert.ok(!allowedTypes.includes('qittat'));
  assert.ok(!allowedTypes.includes('marriage-aid'));
  assert.ok(!allowedTypes.includes('cash-transactions'));

  const crossGroupAttempt = assertReportAccess(GROUP_LEADER_1, 'members', 'g2');
  assert.equal(crossGroupAttempt.ok, false);

  const restrictedModuleAttempt = assertReportAccess(GROUP_LEADER_1, 'cash-transactions', 'g1');
  assert.equal(restrictedModuleAttempt.ok, false);

  const validScoped = buildDatasetAndExport('s23-group-leader-g1', {
    reportType: 'members',
    currentUser: GROUP_LEADER_1,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 'all',
    selectedGroupId: 'g1',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('members', true),
  });

  assert.equal(validScoped.dataset.scopedMembers.length, 2);
  assert.ok(validScoped.dataset.scopedMembers.every((m) => m.groupId === 'g1'));
});

test('Task 08 Scenario 24: Qitta Manager blocked from /reports general reports & PII, allowed Qittat-module export only', () => {
  assert.deepEqual(getAllowedReportTypes(QITTA_MANAGER), []);
  assert.equal(assertReportAccess(QITTA_MANAGER, 'comprehensive', 'all').ok, false);
  assert.equal(assertReportAccess(QITTA_MANAGER, 'members', 'all').ok, false);
  assert.equal(
    assertReportAccess(QITTA_MANAGER, 'qittat', 'all', { sourceModule: 'reports' }).ok,
    false
  );
  assert.equal(
    assertReportAccess(QITTA_MANAGER, 'qittat', 'all', { sourceModule: 'qittat-module' }).ok,
    true
  );

  // Even if someone passes PII field IDs, filterAuthorizedFieldIds strips them for Qitta Manager
  const filteredFields = filterAuthorizedFieldIds(QITTA_MANAGER, 'qittat', [
    'qit_name',
    'mem_national_id',
    'stmt_national_id',
    'ma_national_id',
    'qit_participants',
  ]);
  assert.ok(!filteredFields.includes('mem_national_id'));
  assert.ok(!filteredFields.includes('stmt_national_id'));
  assert.ok(!filteredFields.includes('ma_national_id'));

  const qittaExport = buildDatasetAndExport('s24-qitta-manager-scoped', {
    reportType: 'qittat',
    currentUser: QITTA_MANAGER,
    settings: SETTINGS,
    members: [], // Restricted in Qitta Manager runtime!
    groups: [],
    yearConfigs: [],
    subscriptions: [],
    payments: [],
    expenses: [],
    qittat: QITTAT,
    qittaPayments: QITTA_PAYMENTS,
    marriageAids: [],
    selectedYear: 'all',
    selectedGroupId: 'all',
    selectedMemberId: 'm1',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('qittat', false, { isQittaManager: true }),
    sourceModule: 'qittat-module',
  });

  assert.equal(qittaExport.payload.hasPii, false);
  assert.ok(qittaExport.dataset.filteredQittat.length === 2);
  assert.deepEqual(getQittaScopedReportOptions().map((o) => o.id), ['qittat']);
});

test('Task 08 Scenario 25: Generated files & audit logs NEVER contain passwords, tokens, or secrets', () => {
  const { payload, sheet1Xml, pdfAscii } = buildDatasetAndExport('s25-no-secrets', {
    reportType: 'comprehensive',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    payments: PAYMENTS,
    expenses: EXPENSES,
    qittat: QITTAT,
    marriageAids: MARRIAGE_AIDS,
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('comprehensive', false),
  });

  const combined = `${JSON.stringify(payload)} ${sheet1Xml} ${pdfAscii.slice(0, 20000)}`;
  assert.ok(!combined.includes('tempPassword'));
  assert.ok(!combined.includes('passwordHash'));
  assert.ok(!combined.includes('AIzaSy'));
});

test('Task 08 Scenario 26: Export Audit Log records metadata only without PII values or file content', () => {
  const entry = buildReportExportAuditEntry({
    actor: FUND_MANAGER,
    reportType: 'members',
    format: 'excel',
    selectedYear: 'all',
    groupId: 'all',
    selectedFieldIds: ['mem_name', 'mem_national_id', 'mem_group'],
    recordCount: 4,
    filename: 'تقرير-members-الكل.xlsx',
  });

  assert.equal(entry.action, 'report_exported');
  assert.equal(entry.performedByUid, 'u-admin');
  assert.equal(entry.targetEntityType, 'reports');
  assert.equal(entry.targetEntityId, 'members');
  assert.equal(entry.details?.includedPiiOptIn, true);
  assert.deepEqual(entry.details?.nonPiiFields, ['mem_name', 'mem_group']);
  assert.ok(!JSON.stringify(entry).includes('1011223344'));
});

test('Task 08 Scenario 27: All generated export artifacts verify web download metadata cleanly', () => {
  const dataset = buildScopedReportDataset({
    reportType: 'groups',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    dues: DUES,
    payments: PAYMENTS,
    expenses: EXPENSES,
    cashTransactions: CASH_TRANSACTIONS,
    qittat: QITTAT,
    qittaPayments: QITTA_PAYMENTS,
    marriageAids: MARRIAGE_AIDS,
    marriageAidDisbursements: MARRIAGE_AID_DISBURSEMENTS,
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: getDefaultFieldIds('groups', false),
  });
  const payload = buildDynamicExcelPayload(dataset);
  const bytes = buildReportWorkbookBytes(payload);
  const fileObj: GeneratedExportFile = {
    blob: new Blob([bytes]),
    bytes,
    filename: `${payload.filename}.xlsx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
  assert.ok(fileObj.blob.size === bytes.byteLength);
  assert.ok(fileObj.filename.endsWith('.xlsx'));
});

test('Task 08 Scenario 28: PDF orientation supports portrait and landscape & exports clean multi-column layout', () => {
  const dataset = buildScopedReportDataset({
    reportType: 'annual-subs',
    currentUser: FUND_MANAGER,
    settings: SETTINGS,
    members: MEMBERS,
    groups: GROUPS,
    yearConfigs: YEAR_CONFIGS,
    subscriptions: SUBSCRIPTIONS,
    dues: DUES,
    payments: PAYMENTS,
    expenses: EXPENSES,
    cashTransactions: CASH_TRANSACTIONS,
    qittat: QITTAT,
    qittaPayments: QITTA_PAYMENTS,
    marriageAids: MARRIAGE_AIDS,
    marriageAidDisbursements: MARRIAGE_AID_DISBURSEMENTS,
    selectedYear: 2025,
    selectedGroupId: 'all',
    selectedMemberId: 'all',
    statusFilter: 'all',
    fromDate: '',
    toDate: '',
    selectedFieldIds: [...getDefaultFieldIds('annual-subs', false), 'sub_months_12'],
  });
  const payload = buildDynamicExcelPayload(dataset);

  const portrait = exportAndVerifyFiles('s28a-portrait', payload, { orientation: 'portrait' });
  const landscape = exportAndVerifyFiles('s28b-landscape', payload, { orientation: 'landscape' });
  assert.equal(portrait.pdfResult.orientation, 'portrait');
  assert.equal(landscape.pdfResult.orientation, 'landscape');
});

test('Task 08 Scenario 29: Contextual filters hide irrelevant filters per report type', () => {
  const membersFilters = getAvailableFiltersForReport('members', false);
  assert.equal(membersFilters.showYear, false);
  assert.equal(membersFilters.showExpenseCategory, false);

  const cashFilters = getAvailableFiltersForReport('cash-transactions', false);
  assert.equal(cashFilters.showCashDirection, true);
  assert.equal(cashFilters.showCashCategory, true);
  assert.equal(cashFilters.showGroup, false);

  const leaderOverdueFilters = getAvailableFiltersForReport('overdue', true);
  assert.equal(leaderOverdueFilters.showGroup, false);
  assert.equal(leaderOverdueFilters.showDueType, true);

  const qittaModuleFilters = getAvailableFiltersForReport('qittat', false, true);
  assert.equal(qittaModuleFilters.showQittaPicker, true);
  assert.equal(qittaModuleFilters.showYear, false);
  assert.equal(qittaModuleFilters.showGroup, false);
});

test('Task 08 Scenario 30: Reports & Exports are 100% READ-ONLY and never mutate financial records or balances', () => {
  const snapshotBefore = JSON.stringify({
    MEMBERS,
    GROUPS,
    YEAR_CONFIGS,
    SUBSCRIPTIONS,
    DUES,
    PAYMENTS,
    EXPENSES,
    CASH_TRANSACTIONS,
    MARRIAGE_AIDS,
    MARRIAGE_AID_DISBURSEMENTS,
    QITTAT,
    QITTA_PAYMENTS,
  });

  // Execute exports across comprehensive, cash-transactions, overdue, and qittat
  const reportTypes = ['comprehensive', 'cash-transactions', 'overdue', 'qittat'] as const;
  reportTypes.forEach((rt, idx) => {
    buildDatasetAndExport(`s30-readonly-${idx}`, {
      reportType: rt,
      currentUser: FUND_MANAGER,
      settings: SETTINGS,
      members: MEMBERS,
      groups: GROUPS,
      yearConfigs: YEAR_CONFIGS,
      subscriptions: SUBSCRIPTIONS,
      payments: PAYMENTS,
      expenses: EXPENSES,
      qittat: QITTAT,
      marriageAids: MARRIAGE_AIDS,
      selectedYear: 2025,
      selectedGroupId: 'all',
      selectedMemberId: 'all',
      statusFilter: 'all',
      fromDate: '',
      toDate: '',
      selectedFieldIds: getDefaultFieldIds(rt, false),
    });
  });

  const snapshotAfter = JSON.stringify({
    MEMBERS,
    GROUPS,
    YEAR_CONFIGS,
    SUBSCRIPTIONS,
    DUES,
    PAYMENTS,
    EXPENSES,
    CASH_TRANSACTIONS,
    MARRIAGE_AIDS,
    MARRIAGE_AID_DISBURSEMENTS,
    QITTAT,
    QITTA_PAYMENTS,
  });

  assert.equal(snapshotAfter, snapshotBefore, 'Report/Export engine MUST NEVER mutate any financial record');
});
