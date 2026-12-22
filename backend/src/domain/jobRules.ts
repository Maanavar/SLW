import { HttpError } from '../middleware/httpError';

// One paisa of slack: card settlements are split across lines and can carry float noise.
export const MONEY_TOLERANCE = 0.01;

export interface JobMoney {
  amount: number;
  commissionAmount: number;
  paidAmount: number | null;
  paymentStatus: string | null;
  jobFlowType: string | null;
}

export function derivePaymentStatus(paid: number, due: number): 'Paid' | 'Pending' | 'Partially Paid' {
  if (paid <= 0 || due <= 0) return 'Pending';
  return paid >= due - MONEY_TOLERANCE ? 'Paid' : 'Partially Paid';
}

/**
 * Brings a job's money columns into agreement before they are stored.
 *
 * - Agent work bills the full amount and keeps only `agentCommissionAmount`. A worker
 *   commission left on such a job is billed on top and then belongs to nobody in the P&L.
 * - When a card settlement is recorded, the status column follows from it, so a card can never
 *   read "Paid" with nothing paid. With no settlement recorded the status is left alone.
 *
 * `enforcePaidCap` rejects a settlement larger than the job's bill. It is off for edits that
 * leave `paidAmount` alone, so lowering a bill under an existing settlement stays possible.
 */
export function normalizeJobMoney(
  job: JobMoney,
  options: { enforcePaidCap: boolean }
): { commissionAmount: number; paymentStatus: string | null } {
  const commissionAmount = job.jobFlowType === 'agent_work' ? 0 : job.commissionAmount;
  const bill = job.amount + commissionAmount;

  if (job.paidAmount === null) {
    return { commissionAmount, paymentStatus: job.paymentStatus };
  }

  if (options.enforcePaidCap && job.paidAmount > bill + MONEY_TOLERANCE) {
    throw new HttpError(
      400,
      `Paid amount ${job.paidAmount} is more than the job's bill of ${bill}. Record the excess as a payment instead.`
    );
  }

  return { commissionAmount, paymentStatus: derivePaymentStatus(job.paidAmount, bill) };
}

/** Agent commission plus TDS come out of the job amount; together they cannot exceed it. */
export function assertAgentDeductionsWithinAmount(
  lines: Array<{ amount: number; agentCommissionAmount: number; agentTdsAmount: number }>,
  label: string
): void {
  const total = lines.reduce((sum, line) => sum + line.amount, 0);
  const deductions = lines.reduce((sum, line) => sum + line.agentCommissionAmount + line.agentTdsAmount, 0);
  if (deductions > total + MONEY_TOLERANCE) {
    throw new HttpError(
      400,
      `Agent commission plus TDS (${deductions}) is more than the ${label} amount (${total}).`
    );
  }
}

/** Bill series, Records filters and handler invoices all key off the handler. */
export function assertRmpHandlerPresent(rmpHandler: string | null | undefined): void {
  if (!rmpHandler) {
    throw new HttpError(400, 'Pick the RMP handler (Bhai, Raja or Boopathy) for this job card.');
  }
}

/** A Ramani Motors job may be dated on or before its DC date, never after it. */
export function assertJobNotAfterDcDate(jobDate: string, dcDate: string | null | undefined): void {
  if (dcDate && jobDate > dcDate) {
    throw new HttpError(400, `Job date ${jobDate} cannot be later than the DC date ${dcDate}.`);
  }
}
