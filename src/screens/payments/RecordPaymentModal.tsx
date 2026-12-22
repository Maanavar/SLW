import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { z } from 'zod';
import { useDataStore } from '@/stores/dataStore';
import { useResolvedJobs } from '@/hooks/useResolvedJobs';
import { useCustomersQuery } from '@/hooks/useCustomersQuery';
import { useToast } from '@/hooks/useToast';
import { useFormErrors } from '@/hooks/useFormErrors';

const corePaymentSchema = z.object({
  amount: z.number().positive('Amount must be greater than 0'),
  notes: z.string().max(500, 'Notes must be under 500 characters').optional(),
});
import { Modal } from '@/components/ui/Modal';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { PaymentModeGroup, type PaymentMode } from '@/components/ui/PaymentModeGroup';
import { formatCurrency } from '@/lib/currencyUtils';
import {
  SINGLE_MODE_LABELS,
  buildPaymentScopeFields,
  generateMeaningfulPaymentId,
  getCollectionDisplay,
} from '@/lib/paymentUtils';
import {
  getLocalDateString,
  getMonthInputString,
  getWeekStartDate,
  isDateInRange,
} from '@/lib/dateUtils';
import { calculateCustomerBalance, getJobFinalBillValue, getJobPaidAmount } from '@/lib/jobUtils';
import type { Customer, Job, Payment } from '@/types';
import './RecordPaymentModal.css';

type PaymentScope = 'manual' | 'advance' | 'week' | 'month' | 'range';

function getMonthRange(month: string, today: string): { from: string; to: string } {
  const [yearStr, monthStr] = month.split('-');
  const year = Number(yearStr);
  const mon = Number(monthStr);
  const lastDay = new Date(year, mon, 0).getDate();
  const monthEnd = `${yearStr}-${monthStr}-${String(lastDay).padStart(2, '0')}`;
  return { from: `${yearStr}-${monthStr}-01`, to: monthEnd > today ? today : monthEnd };
}

export interface RecordPaymentPrefill {
  customer?: Customer | null;
  scope?: PaymentScope;
  month?: string;
  rangeFrom?: string;
  rangeTo?: string;
  amount?: number;
  notes?: string;
}

interface RecordPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Seeded on each open. A caller that already knows the customer and period (the
   *  invoice screen) passes them so the scope is right by default rather than by memory. */
  prefill?: RecordPaymentPrefill;
  lockCustomer?: boolean;
}

export function RecordPaymentModal({
  isOpen,
  onClose,
  prefill,
  lockCustomer = false,
}: RecordPaymentModalProps) {
  const { payments, addPayment, jobs } = useDataStore();
  // calculateCustomerBalance reconciles vouchers against raw jobs itself, so it must
  // keep `jobs`. Per-job pending math needs the resolved view or voucher-settled
  // cards still look unpaid.
  const resolvedJobs = useResolvedJobs();
  const { data: allCustomers = [] } = useCustomersQuery();
  const toast = useToast();
  const { errors: fieldErrors, validate: validateFields, clearError, clearAll: clearFieldErrors } = useFormErrors<z.infer<typeof corePaymentSchema>>();

  const customers = allCustomers.filter((c) => c.isActive).sort((a, b) => a.name.localeCompare(b.name));
  const today = getLocalDateString(new Date());
  const currentMonth = getMonthInputString(new Date());

  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [amount, setAmount] = useState('');
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('cash');
  const [breakdownCash, setBreakdownCash] = useState('');
  const [breakdownUPI, setBreakdownUPI] = useState('');
  const [breakdownBank, setBreakdownBank] = useState('');
  const [breakdownCheque, setBreakdownCheque] = useState('');
  const [paymentDate, setPaymentDate] = useState(today);
  const [paymentScope, setPaymentScope] = useState<PaymentScope>('manual');
  const [weekFrom, setWeekFrom] = useState(getWeekStartDate(new Date()));
  const [weekTo, setWeekTo] = useState(today);
  const [selectedMonth, setSelectedMonth] = useState(currentMonth);
  const [rangeFrom, setRangeFrom] = useState('');
  const [rangeTo, setRangeTo] = useState(today);
  const [notes, setNotes] = useState('');
  const [isSettled, setIsSettled] = useState(false);
  const useBreakdown = paymentMode === 'mixed';

  const customerBalance = useMemo(() => {
    if (!selectedCustomer) return { balance: 0 };
    return {
      balance: calculateCustomerBalance(
        jobs,
        payments,
        selectedCustomer.id,
        selectedCustomer.openingBalance || 0,
        selectedCustomer.advanceBalance || 0
      ),
    };
  }, [selectedCustomer, jobs, payments]);

  const collectionDisplay = useMemo(
    () => getCollectionDisplay(customerBalance.balance, selectedCustomer?.advanceBalance ?? 0),
    [customerBalance.balance, selectedCustomer?.advanceBalance]
  );

  const scopeRange = useMemo(() => {
    if (paymentScope === 'week')  return { from: weekFrom, to: weekTo };
    if (paymentScope === 'month') return getMonthRange(selectedMonth, today);
    if (paymentScope === 'range') return { from: rangeFrom, to: rangeTo };
    return null;
  }, [paymentScope, weekFrom, weekTo, selectedMonth, rangeFrom, rangeTo, today]);

  const scopedJobs = useMemo<Job[]>(() => {
    if (!selectedCustomer || !scopeRange) return [];
    return resolvedJobs.filter(j => j.customerId === selectedCustomer.id && isDateInRange(j.date, scopeRange.from, scopeRange.to));
  }, [selectedCustomer, resolvedJobs, scopeRange]);

  const scopedPendingAmount = useMemo(
    () => scopedJobs.reduce((s, j) => s + Math.max(0, getJobFinalBillValue(j) - getJobPaidAmount(j)), 0),
    [scopedJobs]
  );

  // Settling every due is inherently unscoped, so ticking the box drops any scope the user
  // had picked. That used to happen silently and the range was lost without a trace.
  const [scopeClearedBySettle, setScopeClearedBySettle] = useState(false);
  // Read through a ref: adding paymentScope to the deps below would re-run this effect on
  // every scope change and force it straight back to manual.
  const paymentScopeRef = useRef(paymentScope);
  paymentScopeRef.current = paymentScope;

  useEffect(() => {
    if (isSettled && selectedCustomer) {
      setAmount(String(collectionDisplay.toCollect));
      if (paymentScopeRef.current !== 'manual') setScopeClearedBySettle(true);
      setPaymentScope('manual');
    }
    if (!isSettled) setScopeClearedBySettle(false);
  }, [isSettled, selectedCustomer, collectionDisplay.toCollect]);

  useEffect(() => {
    if (paymentScope !== 'manual' && paymentScope !== 'advance') {
      // The advance is a standing, undated figure; netting it off every scoped payment would
      // let the same advance cover each one.
      setAmount(scopedPendingAmount > 0 ? String(scopedPendingAmount) : '');
    }
  }, [paymentScope, scopedPendingAmount]);

  const resetForm = () => {
    clearFieldErrors();
    setSelectedCustomer(null);
    setAmount('');
    setPaymentMode('cash');
    setBreakdownCash(''); setBreakdownUPI(''); setBreakdownBank(''); setBreakdownCheque('');
    setPaymentDate(today);
    setPaymentScope('manual');
    setWeekFrom(getWeekStartDate(new Date()));
    setWeekTo(today);
    setSelectedMonth(currentMonth);
    setRangeFrom(''); setRangeTo(today);
    setNotes('');
    setIsSettled(false);
    setScopeClearedBySettle(false);
  };

  // Seed on the closed→open transition only, reading through a ref: callers pass an object
  // literal, so keying the effect on `prefill` would re-seed on every parent render and
  // stamp over whatever the user had typed.
  const prefillRef = useRef(prefill);
  prefillRef.current = prefill;
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const p = prefillRef.current;
    if (isOpen && !wasOpenRef.current && p) {
      if (p.customer !== undefined) setSelectedCustomer(p.customer);
      if (p.scope) setPaymentScope(p.scope);
      if (p.month) setSelectedMonth(p.month);
      if (p.rangeFrom !== undefined) setRangeFrom(p.rangeFrom);
      if (p.rangeTo !== undefined) setRangeTo(p.rangeTo);
      // A scoped prefill is immediately recomputed from the jobs in scope by the effect
      // above; this only survives for manual scope.
      if (p.amount !== undefined && p.amount > 0) setAmount(String(p.amount));
      if (p.notes !== undefined) setNotes(p.notes);
    }
    wasOpenRef.current = isOpen;
  }, [isOpen]);

  const handleClose = () => { resetForm(); onClose(); };

  const getOutstandingForJob = (job: Job) =>
    Math.max(0, getJobFinalBillValue(job) - getJobPaidAmount(job));

  // NOTE: Job paidAmount is now calculated from payment vouchers (single source of truth).
  // We no longer write paidAmount as a side effect. This prevents divergence between
  // the payment ledger and job state when payments are edited or deleted.
  // See: https://github.com/siva-lathe-works/issues/payment-sync

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (!selectedCustomer) { toast.error('Error', 'Please select a customer'); return; }

    let totalAmount = 0;
    if (useBreakdown) {
      totalAmount = (parseFloat(breakdownCash) || 0) + (parseFloat(breakdownUPI) || 0) +
                    (parseFloat(breakdownBank) || 0) + (parseFloat(breakdownCheque) || 0);
      if (totalAmount <= 0) { toast.error('Error', 'Enter an amount for at least one mode'); return; }
    } else {
      totalAmount = parseFloat(amount) || 0;
    }

    const coreValid = validateFields(corePaymentSchema, { amount: totalAmount, notes: notes || undefined });
    if (!coreValid) return;

    if (paymentDate > today) { toast.error('Error', 'Future payment date not allowed'); return; }

    if (paymentScope !== 'manual' && paymentScope !== 'advance') {
      const requiredScopedAmount = scopedPendingAmount;
      if (!scopeRange?.from || !scopeRange?.to) { toast.error('Error', 'Select a valid date scope'); return; }
      if (scopeRange.from > scopeRange.to)        { toast.error('Error', 'Start date must be before end date'); return; }
      if (scopeRange.from > today || scopeRange.to > today) { toast.error('Error', 'Future dates not allowed'); return; }
      if (scopedJobs.length === 0)                { toast.error('Error', 'No jobs found in selected scope'); return; }
      if (totalAmount < requiredScopedAmount)      { toast.error('Error', 'Amount must cover full scope balance'); return; }
    }

    // No scope means the money is attributed to the payment date, so it lands in whichever
    // month it was collected rather than the month of the work it settles.
    if (paymentScope === 'manual' && !isSettled) {
      const proceed = window.confirm(
        `This payment has no work period attached.\n\nIt will be counted against ${paymentDate} — the day it was collected — not against the month or date range of the work it pays for. Invoices for other periods will not see it.\n\nRecord it anyway?`
      );
      if (!proceed) return;
    }

    try {
      let finalMode: 'Cash' | 'UPI' | 'Bank' | 'Cheque' | 'Mixed' =
        paymentMode === 'mixed' ? 'Mixed' : SINGLE_MODE_LABELS[paymentMode];

      let breakdown: Record<string, number> | undefined;
      if (useBreakdown) {
        const cash   = parseFloat(breakdownCash) || 0;
        const upi    = parseFloat(breakdownUPI) || 0;
        const bank   = parseFloat(breakdownBank) || 0;
        const cheque = parseFloat(breakdownCheque) || 0;
        breakdown = {
          ...(cash   > 0 && { cash }),
          ...(upi    > 0 && { upi }),
          ...(bank   > 0 && { bank }),
          ...(cheque > 0 && { cheque }),
        };
        if (Object.keys(breakdown).length === 1) {
          if (cash)   finalMode = 'Cash';
          else if (upi)    finalMode = 'UPI';
          else if (bank)   finalMode = 'Bank';
          else if (cheque) finalMode = 'Cheque';
        } else {
          finalMode = 'Mixed';
        }
      }

      const paymentCount = payments.filter(p => p.date === paymentDate && p.customerId === selectedCustomer.id).length;
      const customerJobs = resolvedJobs.filter((j) => j.customerId === selectedCustomer.id);
      const customerOutstandingTotal = customerJobs.reduce(
        (sum, job) => sum + getOutstandingForJob(job),
        0
      );

      if (isSettled && totalAmount < customerOutstandingTotal) {
        toast.error(
          'Error',
          `Amount must be at least ${formatCurrency(customerOutstandingTotal)} to settle all dues`
        );
        return;
      }

      const newPayment: Omit<Payment, 'id' | 'createdAt'> = {
        customerId: selectedCustomer.id,
        amount: totalAmount,
        paymentMode: finalMode,
        breakdown,
        date: paymentDate,
        referenceNumber: generateMeaningfulPaymentId(selectedCustomer, paymentDate, paymentCount + 1),
        ...buildPaymentScopeFields(paymentScope, {
          month: selectedMonth,
          from: scopeRange?.from,
          to: scopeRange?.to,
        }),
        notes: notes || undefined,
      };

      await addPayment(newPayment);

      toast.success('Payment recorded', `${formatCurrency(totalAmount)} for ${selectedCustomer.name}`);
      resetForm();
      onClose();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to record payment';
      toast.error('Error', msg);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title="Record Payment" size="md">
      <form onSubmit={handleSubmit} className="rpm-form">

        {/* Customer */}
        <div className="rpm-field">
          <label className="rpm-label">Customer</label>
          <SearchableSelect
            items={customers}
            value={selectedCustomer}
            onChange={setSelectedCustomer}
            getLabel={c => c.shortCode ? `${c.name} (${c.shortCode})` : c.name}
            getKey={c => String(c.id)}
            placeholder="Select customer..."
            disabled={lockCustomer}
          />
        </div>

        {/* Balance info */}
        {selectedCustomer && collectionDisplay.toCollect > 0 && (
          <div className="rpm-balance">
            <div className="rpm-balance-row">
              <span className="rpm-balance-label">Outstanding</span>
              <span className="rpm-balance-val rpm-balance-val--red">{formatCurrency(collectionDisplay.outstandingBeforeAdvance)}</span>
            </div>
            {collectionDisplay.advance > 0 && (
              <>
                <div className="rpm-balance-row">
                  <span className="rpm-balance-label">Advance credit</span>
                  <span className="rpm-balance-val rpm-balance-val--green">{formatCurrency(collectionDisplay.advance)}</span>
                </div>
                <div className="rpm-balance-row rpm-balance-row--divider">
                  <span className="rpm-balance-label">To collect</span>
                  <span className="rpm-balance-val rpm-balance-val--red">{formatCurrency(collectionDisplay.toCollect)}</span>
                </div>
              </>
            )}
          </div>
        )}
        {selectedCustomer && collectionDisplay.credit > 0.005 && (
          <div className="rpm-balance">
            <div className="rpm-balance-row">
              <span className="rpm-balance-label">Customer credit</span>
              <span className="rpm-balance-val rpm-balance-val--green">{formatCurrency(collectionDisplay.credit)}</span>
            </div>
          </div>
        )}

        {/* Settle toggle */}
        <label className="rpm-check-label">
          <input
            type="checkbox"
            className="rpm-check"
            checked={isSettled}
            onChange={e => setIsSettled(e.target.checked)}
            disabled={!selectedCustomer}
          />
          Mark as fully settled
        </label>

        {scopeClearedBySettle && (
          <p className="rpm-scope-hint">
            Settling all dues covers every period, so the scope you selected was cleared.
            Untick this box to record against a single month or date range instead.
          </p>
        )}

        {/* Payment scope (only when not settled) */}
        {!isSettled && (
          <div className="rpm-field">
            <label className="rpm-label">Scope</label>
            <div className="rpm-scope-tabs">
              {(['manual', 'advance', 'week', 'month', 'range'] as PaymentScope[]).map(s => (
                <button
                  key={s}
                  type="button"
                  className={`rpm-scope-btn${paymentScope === s ? ' active' : ''}`}
                  onClick={() => setPaymentScope(s)}
                >
                  {s.charAt(0).toUpperCase() + s.slice(1)}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Hint: manual scope means no period is recorded — nudge toward Month scope for monthly customers */}
        {!isSettled && paymentScope === 'manual' && selectedCustomer && (
          <p className="rpm-scope-hint">
            No period linked. If this payment is for a specific month's work, switch to{' '}
            <button
              type="button"
              className="rpm-scope-hint-btn"
              onClick={() => setPaymentScope('month')}
            >
              Month scope
            </button>{' '}
            so invoices stay accurate.
          </p>
        )}

        {!isSettled && paymentScope === 'advance' && (
          <p className="rpm-scope-hint">
            Money paid ahead of the work. It clears any older dues first; what is left pays this
            customer&apos;s next job cards by itself.
          </p>
        )}

        {/* Scope date pickers */}
        {!isSettled && paymentScope === 'week' && (
          <div className="rpm-grid-2">
            <div className="rpm-field">
              <label className="rpm-label" htmlFor="rpm-week-from">From</label>
              <input id="rpm-week-from" type="date" className="rpm-input" value={weekFrom} onChange={e => setWeekFrom(e.target.value)} max={today} />
            </div>
            <div className="rpm-field">
              <label className="rpm-label" htmlFor="rpm-week-to">To</label>
              <input id="rpm-week-to" type="date" className="rpm-input" value={weekTo} onChange={e => setWeekTo(e.target.value)} max={today} />
            </div>
          </div>
        )}

        {!isSettled && paymentScope === 'month' && (
          <div className="rpm-field">
            <label className="rpm-label">Month</label>
            <div className="rpm-grid-2">
              <select className="rpm-input"
                value={selectedMonth.split('-')[0]}
                onChange={e => setSelectedMonth(`${e.target.value}-${selectedMonth.split('-')[1]}`)}
                aria-label="Year"
              >
                {Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - i).map(y => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
              <select className="rpm-input"
                value={selectedMonth.split('-')[1]}
                onChange={e => setSelectedMonth(`${selectedMonth.split('-')[0]}-${e.target.value}`)}
                aria-label="Month"
              >
                {['01','02','03','04','05','06','07','08','09','10','11','12'].map(m => (
                  <option key={m} value={m}>{new Date(2000, Number(m) - 1).toLocaleString('en-IN', { month: 'long' })}</option>
                ))}
              </select>
            </div>
          </div>
        )}

        {!isSettled && paymentScope === 'range' && (
          <div className="rpm-grid-2">
            <div className="rpm-field">
              <label className="rpm-label" htmlFor="rpm-range-from">From</label>
              <input id="rpm-range-from" type="date" className="rpm-input" value={rangeFrom} onChange={e => setRangeFrom(e.target.value)} max={today} />
            </div>
            <div className="rpm-field">
              <label className="rpm-label" htmlFor="rpm-range-to">To</label>
              <input id="rpm-range-to" type="date" className="rpm-input" value={rangeTo} onChange={e => setRangeTo(e.target.value)} max={today} />
            </div>
          </div>
        )}

        {/* Pending quick-fill */}
        {!isSettled && scopedPendingAmount > 0 && (
          <div className="rpm-quick-fill">
            <span className="rpm-quick-fill-label">Pending: {formatCurrency(scopedPendingAmount)}</span>
            <button type="button" className="rpm-quick-fill-btn" onClick={() => setAmount(String(scopedPendingAmount))}>
              Use amount
            </button>
          </div>
        )}

        {/* Payment mode */}
        <div className="rpm-field">
          <label className="rpm-label">Payment mode</label>
          <PaymentModeGroup value={paymentMode} onChange={setPaymentMode} />
        </div>

        {/* Amount fields */}
        {useBreakdown ? (
          <div className="rpm-grid-2">
            {[
              { id: 'rpm-cash',   label: 'Cash',   val: breakdownCash,   set: setBreakdownCash },
              { id: 'rpm-upi',    label: 'UPI',    val: breakdownUPI,    set: setBreakdownUPI },
              { id: 'rpm-bank',   label: 'Bank',   val: breakdownBank,   set: setBreakdownBank },
              { id: 'rpm-cheque', label: 'Cheque', val: breakdownCheque, set: setBreakdownCheque },
            ].map(({ id, label, val, set }) => (
              <div key={id} className="rpm-field">
                <label className="rpm-label" htmlFor={id}>{label}</label>
                <input id={id} type="number" className="rpm-input" placeholder="0.00"
                  value={val} onChange={e => { set(e.target.value); clearError('amount'); }} step="0.01" min="0" />
              </div>
            ))}
            {fieldErrors.amount && <p className="rpm-field-error">{fieldErrors.amount}</p>}
          </div>
        ) : (
          <div className="rpm-field">
            <label className="rpm-label" htmlFor="rpm-amount">Amount (INR)</label>
            <input id="rpm-amount" type="number"
              className={`rpm-input rpm-input--lg${fieldErrors.amount ? ' rpm-input--error' : ''}`}
              placeholder="0.00" value={amount}
              onChange={e => { setAmount(e.target.value); clearError('amount'); }}
              step="0.01" min="0" required />
            {fieldErrors.amount && <p className="rpm-field-error">{fieldErrors.amount}</p>}
            {selectedCustomer && collectionDisplay.toCollect > 0 && (
              <div className="rpm-fill-chips">
                <button type="button" className="rpm-fill-chip"
                  onClick={() => setAmount(String(collectionDisplay.toCollect))}>
                  {collectionDisplay.advance > 0 ? 'After advance' : 'Balance'}: {formatCurrency(collectionDisplay.toCollect)}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Date */}
        <div className="rpm-field">
          <label className="rpm-label" htmlFor="rpm-date">Payment date</label>
          <input id="rpm-date" type="date" className="rpm-input" value={paymentDate}
            onChange={e => setPaymentDate(e.target.value)} max={today} required />
        </div>

        {/* Notes */}
        <div className="rpm-field">
          <label className="rpm-label" htmlFor="rpm-notes">Notes</label>
          <textarea id="rpm-notes"
            className={`rpm-input rpm-textarea${fieldErrors.notes ? ' rpm-input--error' : ''}`}
            rows={2} placeholder="Optional notes..." value={notes}
            onChange={e => { setNotes(e.target.value); clearError('notes'); }}
            maxLength={500}
          />
          {fieldErrors.notes
            ? <p className="rpm-field-error">{fieldErrors.notes}</p>
            : notes.length > 400 && <p className="rpm-field-hint">{500 - notes.length} chars remaining</p>
          }
        </div>

        <button type="submit" className="btn btn-accent rpm-submit" disabled={!selectedCustomer}>
          Record Payment
        </button>
      </form>
    </Modal>
  );
}
