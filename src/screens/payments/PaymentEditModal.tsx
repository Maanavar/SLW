import { useEffect, useState } from 'react';
import { useDataStore } from '@/stores/dataStore';
import { useToast } from '@/hooks/useToast';
import { Modal } from '@/components/ui/Modal';
import { formatCurrency } from '@/lib/currencyUtils';
import { getPaymentDisplayId } from '@/lib/paymentUtils';
import { getPaymentAccountingRange } from '@/lib/customerBalanceUtils';
import { formatDate, getLocalDateString } from '@/lib/dateUtils';
import type { Payment } from '@/types';
import './PaymentEditModal.css';

interface PaymentEditModalProps {
  isOpen: boolean;
  payment: Payment | null;
  customerName: string;
  onClose: () => void;
}

export function PaymentEditModal({
  isOpen,
  payment,
  customerName,
  onClose,
}: PaymentEditModalProps) {
  const { updatePayment, deletePayment } = useDataStore();
  const toast = useToast();
  const today = getLocalDateString(new Date());

  const [amount, setAmount] = useState(payment?.amount.toString() || '');
  const [paymentDate, setPaymentDate] = useState(payment?.date || today);
  const [paymentMode, setPaymentMode] = useState<Payment['paymentMode']>(
    payment?.paymentMode || 'Cash'
  );
  const [notes, setNotes] = useState(payment?.notes || '');
  const [paymentForMonth, setPaymentForMonth] = useState(payment?.paymentForMonth || '');
  const [paymentForFromDate, setPaymentForFromDate] = useState(payment?.paymentForFromDate || '');
  const [paymentForDate, setPaymentForDate] = useState(payment?.paymentForDate || '');
  const [isAdvance, setIsAdvance] = useState(Boolean(payment?.isAdvance));
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Sync form state when payment changes
  useEffect(() => {
    if (payment && isOpen) {
      setAmount(payment.amount.toString());
      setPaymentDate(payment.date);
      setPaymentMode(payment.paymentMode);
      setNotes(payment.notes || '');
      setPaymentForMonth(payment.paymentForMonth || '');
      setPaymentForFromDate(payment.paymentForFromDate || '');
      setPaymentForDate(payment.paymentForDate || '');
      setIsAdvance(Boolean(payment.isAdvance));
    }
  }, [payment, isOpen]);

  const effectivePeriodHint = (() => {
    const { from, to } = getPaymentAccountingRange({
      date: paymentDate || today,
      paymentForMonth: paymentForMonth || null,
      paymentForDate: paymentForDate || null,
      paymentForFromDate: paymentForFromDate || null,
    });
    return from === to
      ? `currently counted on ${formatDate(from)}.`
      : `currently counted across ${formatDate(from)} – ${formatDate(to)}.`;
  })();

  const handleSave = async () => {
    if (!payment) return;

    if (!amount || parseFloat(amount) <= 0) {
      toast.error('Error', 'Please enter a valid amount');
      return;
    }

    if (paymentDate > today) {
      toast.error('Error', 'Future payment date is not allowed');
      return;
    }

    setIsSaving(true);
    try {
      await updatePayment(payment.id, {
        amount: parseFloat(amount),
        date: paymentDate,
        paymentMode,
        notes: notes || undefined,
        // null, not undefined — undefined is dropped from the request body and the
        // backend keeps the old scope, making a wrong period impossible to remove.
        paymentForMonth: (!isAdvance && paymentForMonth) || null,
        paymentForFromDate: (!isAdvance && paymentForFromDate) || null,
        paymentForDate: (!isAdvance && paymentForDate) || null,
        isAdvance,
      });
      toast.success('Success', 'Payment updated successfully');
      onClose();
    } catch (error) {
      console.error('Save error:', error);
      toast.error('Error', 'Failed to update payment');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!payment) return;

    const confirmed = window.confirm(
      `Delete payment of ${formatCurrency(payment.amount)}?\n\nThis will remove the payment record. Customer balance and invoice amounts will be recalculated based on remaining payments.\n\nThis action cannot be undone.`
    );

    if (!confirmed) return;

    setIsDeleting(true);
    try {
      await deletePayment(payment.id);
      toast.success('Success', 'Payment deleted successfully');
      onClose();
    } catch (error) {
      console.error('Delete error:', error);
      toast.error('Error', 'Failed to delete payment');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`Edit Payment - ${customerName}`} size="md">
      <div className="payment-edit-form">
        <div className="form-group">
          <label className="form-label">Payment ID</label>
          <div className="form-display">{payment ? getPaymentDisplayId(payment) : '-'}</div>
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="edit-amount">
            Amount (INR)
          </label>
          <input
            id="edit-amount"
            type="number"
            className="form-input"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            step="0.01"
            min="0"
          />
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="edit-date">
            Payment Date
          </label>
          <input
            id="edit-date"
            type="date"
            className="form-input"
            value={paymentDate}
            onChange={(e) => setPaymentDate(e.target.value)}
            max={today}
          />
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="edit-mode">
            Payment Mode
          </label>
          <select
            id="edit-mode"
            className="form-input"
            value={paymentMode}
            onChange={(e) => setPaymentMode(e.target.value as Payment['paymentMode'])}
          >
            <option value="Cash">Cash</option>
            <option value="Bank">Bank</option>
            <option value="UPI">UPI</option>
            <option value="Cheque">Cheque</option>
            <option value="Mixed">Mixed (Multiple Modes)</option>
          </select>
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="edit-notes">
            Notes
          </label>
          <textarea
            id="edit-notes"
            className="form-textarea"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
          />
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="edit-advance">
            <input
              id="edit-advance"
              type="checkbox"
              checked={isAdvance}
              onChange={(e) => setIsAdvance(e.target.checked)}
            />{' '}
            Advance for future work
          </label>
          <p className="form-hint">
            Clears any older dues first; what is left pays the customer&apos;s next job cards.
          </p>
        </div>

        {!isAdvance && <div className="form-group">
          <label className="form-label">Payment Scope (Optional)</label>
          <p className="form-hint">
            The work period this payment settles. Leave all three blank and it counts against
            the payment date instead — {effectivePeriodHint}
          </p>

          <div className="form-group">
            <label className="form-label" htmlFor="edit-month">
              For Month (YYYY-MM)
            </label>
            <input
              id="edit-month"
              type="text"
              className="form-input"
              placeholder="e.g., 2024-05"
              value={paymentForMonth}
              onChange={(e) => setPaymentForMonth(e.target.value)}
              pattern="\d{4}-\d{2}"
            />
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="edit-from-date">
              From Date (YYYY-MM-DD)
            </label>
            <input
              id="edit-from-date"
              type="date"
              className="form-input"
              value={paymentForFromDate}
              onChange={(e) => setPaymentForFromDate(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="edit-to-date">
              To Date (YYYY-MM-DD)
            </label>
            <input
              id="edit-to-date"
              type="date"
              className="form-input"
              value={paymentForDate}
              onChange={(e) => setPaymentForDate(e.target.value)}
            />
          </div>
        </div>}

        <div className="payment-edit-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleSave}
            disabled={isSaving || isDeleting}
          >
            {isSaving ? 'Saving...' : 'Save Changes'}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={handleDelete}
            disabled={isSaving || isDeleting}
          >
            {isDeleting ? 'Deleting...' : 'Delete Payment'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
