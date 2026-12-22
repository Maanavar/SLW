import type {
  CustomerType,
  ExpenseCategory,
  InvoiceGroup,
  JobFlowType,
  PaymentMode,
  PaymentStatus,
  RmpHandler,
  ShareType,
  WorkMode,
} from '@/constants/domain';

export type {
  CustomerType,
  ExpenseCategory,
  InvoiceGroup,
  JobFlowType,
  PaymentMode,
  PaymentStatus,
  RmpHandler,
  ShareType,
  WorkMode,
};

export interface Customer {
  id: number;
  name: string;
  shortCode: string;
  type: CustomerType;
  hasCommission: boolean;
  requiresDc: boolean;
  hasBillNo?: boolean;
  advanceBalance?: number;
  openingBalance?: number;
  notes: string;
  isActive: boolean;
  /** Explicit invoice billing group. Overrides shortCode-based detection when set. */
  invoiceGroup?: InvoiceGroup | null;
}

export interface WorkType {
  id: number;
  category: string;
  name: string;
  shortCode: string;
  defaultUnit: string;
  defaultRate: number;
  isActive?: boolean;
}

export interface Job {
  id: number;
  customerId: number;
  workTypeName: string;
  workName?: string;
  quantity: number;
  amount: number;
  commissionAmount: number;
  date: string;
  paymentStatus?: PaymentStatus;
  paymentMode?: string;
  paidAmount?: number;
  workMode?: WorkMode;
  isSpotWork?: boolean;
  jobCardId?: string;
  jobCardLine?: number;
  billNo?: string;
  notes?: string;
  // DC Fields
  dcNo?: string | null;
  vehicleNo?: string | null;
  dcDate?: string | null;
  dcApproval?: boolean;
  // RMP handler tag (Bhai = people vehicles, Raja = commercial vehicles)
  rmpHandler?: RmpHandler | null;
  // Job ownership and commission direction:
  // - slw_work: SLW did the work, worker commission is payable (expense)
  // - agent_work: external agent job routed via SLW, agent commission is receivable (income)
  jobFlowType?: JobFlowType;
  externalDc?: boolean;
  agentName?: string;
  agentCommissionAmount?: number;
  agentTdsAmount?: number;
  agentSettlementPaidAmount?: number;
  // Commission Worker Tagging
  commissionWorkerId?: number;
  commissionWorkerName?: string;
  createdAt?: string;
}

export interface PaymentBreakdown {
  cash?: number;
  upi?: number;
  bank?: number;
  cheque?: number;
}

export interface Payment {
  id: number;
  customerId: number;
  amount: number;
  date: string;
  paymentMode: PaymentMode;
  breakdown?: PaymentBreakdown;
  referenceNumber?: string;
  // Nullable so an update can *clear* a wrong scope: `undefined` is dropped by
  // JSON.stringify and the backend then leaves the stored value untouched.
  paymentForMonth?: string | null;
  paymentForDate?: string | null;
  paymentForFromDate?: string | null;
  /** Paid ahead of the work: settles job cards booked after its date. Never has a scope. */
  isAdvance?: boolean;
  notes?: string;
  createdAt?: string;
}

export interface Expense {
  id: number;
  category: ExpenseCategory;
  description: string;
  amount: number;
  date: string;
  isRecurring: boolean;
  recurringDay?: number; // Day of month (1-28) when recurring expense happens. E.g. 5 = 5th of each month
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ActivityLog {
  id: number;
  actorUserId?: number | null;
  actorName?: string | null;
  entityType: string;
  entityId?: string | null;
  action: string;
  message?: string | null;
  before?: unknown;
  after?: unknown;
  metadata?: unknown;
  createdAt: string;
}

export interface Toast {
  id: string;
  title: string;
  message: string;
  type: 'success' | 'error' | 'info';
}

export interface Modal {
  isOpen: boolean;
  type: 'customer' | 'worktype' | 'category' | null;
  id?: number;
}

export interface MonthlyBalance {
  monthKey: string;
  monthLabel: string;
  totalNet: number;
  paidFromJobs: number;
  paidFromPayments: number;
  balance: number;
  jobs: Job[];
}

export interface JobGroup {
  key: string;
  jobs: Job[];
  primary: Job;
  totalAmount: number;
  totalNet: number;
  totalCommission: number;
  totalQuantity: number;
  lineCount: number;
}

export interface JobSummary {
  jobs: number;
  billed: number;
  commission: number;
  net: number;
  received: number;
  pending: number;
}

export interface PeriodRange {
  from: string;
  to: string;
}

export interface CommissionWorker {
  id: number;
  customerId: number;
  name: string;
  shareType: ShareType;
  shareValue: number; // if percentage: 0-100, if fixed: fixed rupee amount
  isActive: boolean;
  isAgent?: boolean; // true = external agent (commission is income), false/undefined = worker (commission is expense)
  createdAt?: string;
}

/**
 * A deposit of TDS previously withheld from agent payouts.
 *
 * Job rows record the deduction; these record the payment that discharges it. Both are
 * needed — with only the deduction side the liability grows forever and never clears.
 */
export interface TdsRemittance {
  id: number;
  amount: number;
  /** Date the deposit was actually made. */
  date: string;
  /** Deduction period this deposit covers. */
  periodFrom: string;
  periodTo: string;
  challanNumber?: string | null;
  bsrCode?: string | null;
  challanSerialNo?: string | null;
  notes?: string | null;
  createdAt?: string;
}

export interface CommissionPayment {
  id: number;
  workerId: number;
  workerName: string;
  customerId: number;
  jobIds: number[];
  amount: number;
  date: string;
  notes?: string;
  createdAt?: string;
  paymentType?: 'worker' | 'agent';
  agentName?: string;
}

export interface AuthUser {
  id: number | null;
  name: string;
  role: 'admin';
}

export interface FollowUpCustomerRow {
  customerId: number;
  customerName: string;
  shortCode: string;
  customerType: string;
  outstanding: number;
  oldestOutstandingDays: number;
  ageingBucket: 'Current' | '8-30' | '31-60' | '61-90' | '90+';
  nextFollowUpDate: string | null;
  followUpNotes: string | null;
  lastJobDate: string | null;
  lastPaymentDate: string | null;
}

export interface FollowUpOverview {
  asOfDate: string;
  rows: FollowUpCustomerRow[];
  ageingSummary: Array<{
    bucket: FollowUpCustomerRow['ageingBucket'];
    customerCount: number;
    outstandingAmount: number;
  }>;
  callList: FollowUpCustomerRow[];
}

export interface MonthLockRecord {
  monthKey: string;
  notes: string | null;
  lockedByUserId: number | null;
  lockedByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export type DeducteeType = 'individual' | 'huf' | 'company' | 'firm' | 'other';

/** Tax identity of an external agent, matched to job cards by the agent's name. */
export interface AgentProfile {
  id: number;
  name: string;
  pan: string | null;
  deducteeType: DeducteeType;
  tdsSection: string | null;
  notes: string | null;
}

export type TdsRegisterWarning = 'NO_PROFILE' | 'NO_PAN' | 'NO_SECTION' | 'BELOW_NO_PAN_RATE';

export interface TdsRegisterRow {
  jobId: number;
  date: string;
  agentName: string;
  pan: string | null;
  deducteeType: DeducteeType | null;
  tdsSection: string | null;
  /** Amount credited to the agent before tax: the job amount less SLW's commission. */
  amountCredited: number;
  tdsDeducted: number;
  ratePercent: number;
  warnings: TdsRegisterWarning[];
}

export interface TdsRegister {
  from: string;
  to: string;
  rows: TdsRegisterRow[];
  remittances: TdsRemittance[];
  summary: {
    rowCount: number;
    totalCredited: number;
    totalTds: number;
    totalDeposited: number;
    undeposited: number;
    rowsMissingPan: number;
    rowsMissingSection: number;
  };
}

export interface MonthLockOverrideStatus {
  active: boolean;
  until: string | null;
  /** Months the override lifts; null means every locked month. */
  monthKeys: string[] | null;
  reason: string | null;
  setByName: string | null;
  remainingMinutes: number;
}

export interface MonthLockStateResponse {
  locks: MonthLockRecord[];
  override: MonthLockOverrideStatus;
}

export interface BackupListItem {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
  mode: 'manual' | 'scheduled';
  triggeredBy: string | null;
}

export interface BackupScheduleSettings {
  enabled: boolean;
  scheduleTime: string;
}

export type RmpBillScanField =
  | 'dcNo'
  | 'date'
  | 'vehicleNo'
  | 'vehicleModel'
  | 'roNo'
  | 'lines'
  | 'handler';

export interface RmpBillScanResult {
  source: 'claude' | 'offline';
  notice: string | null;
  dcNo: string | null;
  date: string | null;
  vehicleNo: string | null;
  vehicleModel: string | null;
  roNo: string | null;
  lines: Array<{ text: string; workTypeName: string | null; quantity: number }>;
  handler: 'Bhai' | 'Raja' | 'Boopathy' | null;
  handlerReason: string;
  uncertainFields: RmpBillScanField[];
}

export interface PhotoUpload {
  mediaType: 'image/jpeg' | 'image/png';
  dataBase64: string;
}

export interface JobCardPhoto {
  jobCardId: string;
  mimeType: string;
  dataBase64: string;
  createdAt: string;
}
