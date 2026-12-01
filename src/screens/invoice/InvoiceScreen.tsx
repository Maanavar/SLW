import { useEffect, useMemo, useRef, useState } from 'react';
import { useDataStore } from '@/stores/dataStore';
import { useCustomersQuery } from '@/hooks/useCustomersQuery';
import { useWorkTypesQuery } from '@/hooks/useWorkTypesQuery';
import { formatCurrency } from '@/lib/currencyUtils';
import { getLocalDateString } from '@/lib/dateUtils';
import { getJobFinalBillValue, isMahalingamCustomer } from '@/lib/jobUtils';
import { getPaymentEffectivePeriodKey } from '@/lib/reportUtils';
import {
  buildAllocatedCollectionTotals,
  calculateCustomerBalanceAmounts,
  calculateOpeningBalanceForPeriod,
  calculateVoucherAwareJobOutstanding,
  getAccountingPaymentsInRange,
} from '@/lib/customerBalanceUtils';
import {
  SINGLE_MODE_LABELS,
  buildPaymentScopeFields,
  generateMeaningfulPaymentId,
} from '@/lib/paymentUtils';
import { isWagenAutosCustomerLabel } from '@/constants/customers';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { PaymentModeGroup, type PaymentMode } from '@/components/ui/PaymentModeGroup';
import {
  RecordPaymentModal,
  type RecordPaymentPrefill,
} from '@/screens/payments/RecordPaymentModal';
import { useToast } from '@/hooks/useToast';
import type { Customer, Job, WorkType } from '@/types';
import { RMP_HANDLERS, type RmpHandler } from '@/constants/domain';
import './InvoiceScreen.css';

// â”€â”€â”€ Customer group detection â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

type CustomerGroup = 'rmp' | 'ww' | 'nm' | 'default';

function getCustomerGroup(customer: Customer): CustomerGroup {
  // Explicit field takes priority over shortCode heuristic
  if (customer.invoiceGroup) return customer.invoiceGroup;
  const code = customer.shortCode.toUpperCase().trim();
  if (code === 'RMP') return 'rmp';
  if (code === 'WW') return 'ww';
  if (isMahalingamCustomer(customer)) return 'nm';
  return 'default';
}

// â”€â”€â”€ Work type full name lookup â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// job.workTypeName = full name (what we want to display)
// job.workName     = shortCode (never use as display text)
//
// resolveWorkTypeName cross-checks against the live workTypes store so that
// any shortCode or legacy abbreviated value is expanded to the current full name.

function resolveWorkTypeName(rawName: string, workTypes: WorkType[]): string {
  if (!rawName) return '-';
  const lower = rawName.toLowerCase().trim();

  // 1. Exact match on full name (most common path)
  const byName = workTypes.find((wt) => wt.name.toLowerCase() === lower);
  if (byName) return byName.name;

  // 2. Exact match on shortCode (handles legacy entries stored as code)
  const byCode = workTypes.find((wt) => wt.shortCode.toLowerCase() === lower);
  if (byCode) return byCode.name;

  // 3. Partial prefix match â€” handles cases where only the first word(s) were
  //    stored (e.g. "Surface" expanding to "Surface Grinding")
  const byPrefix = workTypes.find((wt) => wt.name.toLowerCase().startsWith(lower + ' '));
  if (byPrefix) return byPrefix.name;

  // 4. Return the raw value as-is (best effort for truly unknown entries)
  return rawName;
}

function resolveWorkLabel(job: Job, workTypes: WorkType[]): string {
  const base = resolveWorkTypeName(job.workTypeName || job.workName || '', workTypes);
  return (job.workMode === 'Spot' || job.isSpotWork) ? `${base} (Spot)` : base;
}

// â”€â”€â”€ Date helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function getMonthRange(month: string): { start: string; end: string } {
  const [year, m] = month.split('-').map(Number);
  const start = `${year}-${String(m).padStart(2, '0')}-01`;
  const lastDay = new Date(year, m, 0).getDate();
  const end = `${year}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { start, end };
}

function getMonthLabel(month: string): string {
  const [year, m] = month.split('-').map(Number);
  return new Date(year, m - 1, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
}

function formatDate(dateStr: string): string {
  if (!dateStr) return '-';
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatDateShort(dateStr: string): string {
  if (!dateStr) return '-';
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
  });
}

function isWpCustomer(customer: Customer | null): boolean {
  if (!customer) return false;
  const code = (customer.shortCode || '').trim().toUpperCase();
  const name = (customer.name || '').trim().toUpperCase();
  return code === 'WP' || name === 'WP' || name.startsWith('WP ');
}

function isWagenAutosCustomer(customer: Customer | null): boolean {
  if (!customer) return false;
  return isWagenAutosCustomerLabel(customer.name, customer.shortCode);
}

function getBillNumberSortValue(value?: string): number {
  if (!value) return Number.MAX_SAFE_INTEGER;
  const match = value.match(/\d+/);
  if (!match) return Number.MAX_SAFE_INTEGER;
  const parsed = Number.parseInt(match[0], 10);
  return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
}
// â”€â”€â”€ Main screen â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export function InvoiceScreen() {
  const { jobs, payments, addPayment, ensureRangeLoaded } = useDataStore();
  const { data: customers = [] } = useCustomersQuery();
  const { data: workTypes = [] } = useWorkTypesQuery();
  const invoiceRef = useRef<HTMLDivElement>(null);
  const toast = useToast();

  const today = getLocalDateString();
  const currentMonth = today.substring(0, 7);

  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [selectedMonth, setSelectedMonth] = useState(currentMonth);
  const [rangeFrom, setRangeFrom] = useState('');
  const [rangeTo, setRangeTo] = useState(today);
  const [monthlyPeriodMode, setMonthlyPeriodMode] = useState<'month' | 'range'>('month');
  const [rmpHandlerFilter, setRmpHandlerFilter] = useState<'all' | RmpHandler>('all');

  // Compute per-customer outstanding balance (all-time) for sort order
  const customerBalanceMap = useMemo(() => {
    const rows = calculateCustomerBalanceAmounts(customers, jobs, payments);
    return new Map(Array.from(rows.values()).map((row) => [row.customerId, row.balance]));
  }, [customers, jobs, payments]);

  // Monthly + Invoice are always shown; Party-Credit only when unpaid balance exists.
  const eligibleCustomers = useMemo(
    () =>
      customers
        .filter((c) => {
          if (!c.isActive) return false;
          if (c.type === 'Monthly' || c.type === 'Invoice') return true;
          if (c.type === 'Party-Credit') return (customerBalanceMap.get(c.id) ?? 0) > 0;
          return false;
        })
        .sort((a, b) => (customerBalanceMap.get(b.id) ?? 0) - (customerBalanceMap.get(a.id) ?? 0)),
    [customers, customerBalanceMap]
  );

  const isMonthly = selectedCustomer?.type === 'Monthly';
  const isMonthPeriod = isMonthly && monthlyPeriodMode === 'month';

  const handleMonthlyPeriodModeChange = (mode: 'month' | 'range') => {
    if (mode === 'range' && monthlyPeriodMode === 'month') {
      // Start the range on the month that was being viewed so the switch doesn't jump periods.
      const r = getMonthRange(selectedMonth);
      setRangeFrom(r.start);
      setRangeTo(r.end > today ? today : r.end);
    }
    setMonthlyPeriodMode(mode);
  };
  const customerGroup = selectedCustomer ? getCustomerGroup(selectedCustomer) : 'default';
  const isDcGroup = customerGroup === 'rmp' || customerGroup === 'ww' || customerGroup === 'nm';
  const hidePreviousBalance = isWpCustomer(selectedCustomer) || isWagenAutosCustomer(selectedCustomer);

  const { periodStart, periodEnd } = useMemo(() => {
    if (!selectedCustomer) return { periodStart: '', periodEnd: '' };
    if (isMonthPeriod) {
      const r = getMonthRange(selectedMonth);
      return { periodStart: r.start, periodEnd: r.end };
    }
    return { periodStart: rangeFrom, periodEnd: rangeTo };
  }, [selectedCustomer, isMonthPeriod, selectedMonth, rangeFrom, rangeTo]);

  useEffect(() => {
    if (!periodStart || !periodEnd) return;
    void ensureRangeLoaded({ from: periodStart, to: periodEnd });
  }, [ensureRangeLoaded, periodEnd, periodStart]);

  const customerJobs = useMemo(
    () => jobs.filter((j) => j.customerId === selectedCustomer?.id),
    [jobs, selectedCustomer]
  );

  const customerPayments = useMemo(
    () => payments.filter((p) => p.customerId === selectedCustomer?.id),
    [payments, selectedCustomer]
  );

  const periodJobs = useMemo(
    () =>
      [...customerJobs.filter((j) => {
        if (!periodStart || j.date < periodStart || j.date > periodEnd) return false;
        if (customerGroup === 'rmp' && rmpHandlerFilter !== 'all') {
          const handler = (j.rmpHandler ?? '').toLowerCase();
          if (handler !== rmpHandlerFilter.toLowerCase()) return false;
        }
        return true;
      })].sort(
        (a, b) => {
          if (customerGroup === 'rmp') {
            const billDiff = getBillNumberSortValue(a.billNo) - getBillNumberSortValue(b.billNo);
            if (billDiff !== 0) return billDiff;
            const billLabelDiff = (a.billNo ?? '').localeCompare(b.billNo ?? '', undefined, {
              numeric: true,
              sensitivity: 'base',
            });
            if (billLabelDiff !== 0) return billLabelDiff;
          }
          const d = a.date.localeCompare(b.date);
          if (d !== 0) return d;
          return (a.billNo ?? '').localeCompare(b.billNo ?? '', undefined, {
            numeric: true,
            sensitivity: 'base',
          });
        }
      ),
    [customerJobs, periodStart, periodEnd, customerGroup, rmpHandlerFilter]
  );

  const periodPayments = useMemo(() => {
    if (!periodStart) return [];
    if (isMonthPeriod) {
      // For monthly billing, match by effective accounting period month
      const periodMonthKey = periodStart.substring(0, 7);
      return customerPayments.filter((p) => getPaymentEffectivePeriodKey(p) === periodMonthKey);
    }
    // For date-range billing, match by the payment's accounting range so explicit
    // scope (paymentForMonth / paymentForDate / paymentForFromDate) overrides the
    // physical payment date — payments scoped to other periods stay out.
    return getAccountingPaymentsInRange(customerPayments, { from: periodStart, to: periodEnd });
  }, [customerPayments, periodStart, periodEnd, isMonthPeriod]);

  // Voucher money is credited to the period of the work it settles, so a payment whose scope
  // spans several months is split across them instead of counted whole in each.
  //
  // When an RMP handler filter narrows the invoice, only that handler's works are billed, so
  // only the money settling those works may be deducted. Allocation still runs over the
  // customer's full job list — a voucher settles whatever it settles — but the total is then
  // taken across the invoiced works alone. Deducting the whole period's receipts from a
  // filtered bill understated Balance Due and could drive it negative.
  const periodResidualPaid = useMemo(() => {
    if (!selectedCustomer || !periodStart) return 0;

    const isFiltered = periodJobs.length !== customerJobs.filter(
      (j) => j.date >= periodStart && j.date <= periodEnd
    ).length;

    if (!isFiltered) {
      return (
        buildAllocatedCollectionTotals(customerJobs, customerPayments, {
          from: periodStart,
          to: periodEnd,
        }).get(selectedCustomer.id) || 0
      );
    }

    const invoicedJobIds = new Set(periodJobs.map((job) => job.id));
    return calculateVoucherAwareJobOutstanding(customerJobs, customerPayments, selectedCustomer.id)
      .filter((row) => invoicedJobIds.has(row.job.id))
      .reduce((sum, row) => sum + row.paidAmount, 0);
  }, [customerJobs, customerPayments, periodJobs, periodStart, periodEnd, selectedCustomer]);

  // Old balance: openingBalance (from customer profile) + total billed before period start - total paid before period start
  const oldBalance = useMemo(() => {
    if (!selectedCustomer) return 0;
    return calculateOpeningBalanceForPeriod(customerJobs, customerPayments, {
      customerId: selectedCustomer.id,
      periodStart,
      openingBalance: Number(selectedCustomer.openingBalance) || 0,
    });
  }, [customerJobs, customerPayments, periodStart, selectedCustomer]);

  const periodTotal = useMemo(
    () => periodJobs.reduce((s, j) => s + getJobFinalBillValue(j), 0),
    [periodJobs]
  );

  const paymentsReceived = useMemo(
    () => periodResidualPaid,
    [periodResidualPaid]
  );

  // Payments in this period that have no explicit scope — they landed here via physical date fallback.
  // We surface a warning so the user knows these may be misattributed if they were meant for another period.
  const unscopedPeriodPaymentCount = useMemo(() => {
    if (!isMonthPeriod) return 0;
    return periodPayments.filter(
      (p) => !p.paymentForMonth && !p.paymentForDate && !p.paymentForFromDate
    ).length;
  }, [periodPayments, isMonthPeriod]);

  // For DC group customers, old balance isn't aggregated (invoice is per-period)
  const grossTotal = isDcGroup || hidePreviousBalance ? periodTotal : oldBalance + periodTotal;
  const balanceDue = grossTotal - paymentsReceived;

  const periodLabel = useMemo(() => {
    if (!selectedCustomer) return '';
    if (isMonthPeriod) return getMonthLabel(selectedMonth);
    if (rangeFrom && rangeTo) return `${formatDate(rangeFrom)} - ${formatDate(rangeTo)}`;
    return '';
  }, [selectedCustomer, isMonthPeriod, selectedMonth, rangeFrom, rangeTo]);

  const invoiceNumber = selectedCustomer
    ? `INV-${today.replace(/-/g, '')}-${String(selectedCustomer.id).padStart(3, '0')}`
    : '';

  const canGenerate = !!(selectedCustomer && periodStart && periodEnd);

  // ── Quick pay ────────────────────────────────────────────────────────────────
  // Scoped to the invoiced period, never to Balance Due: Balance Due carries the old
  // balance forward, and crediting that whole sum to this period would report it as
  // over-collected while the earlier period stays open.
  const periodOutstanding = Math.max(0, periodTotal - paymentsReceived);
  const quickScope = isMonthPeriod ? 'month' : 'range';

  const [quickAmount, setQuickAmount] = useState('');
  const [quickMode, setQuickMode] = useState<Exclude<PaymentMode, 'mixed'>>('cash');
  const [quickDate, setQuickDate] = useState(today);
  const [isRecording, setIsRecording] = useState(false);
  const [isPayModalOpen, setIsPayModalOpen] = useState(false);

  useEffect(() => {
    setQuickAmount(periodOutstanding > 0 ? String(periodOutstanding) : '');
    setQuickDate(today);
  }, [selectedCustomer?.id, periodStart, periodEnd, periodOutstanding, today]);

  const payPrefill = useMemo<RecordPaymentPrefill>(
    () => ({
      customer: selectedCustomer,
      // Nothing left in this period means the money is for earlier work, so we hand the
      // modal an unset scope rather than silently misfiling it here.
      scope: periodOutstanding > 0 ? quickScope : 'manual',
      month: selectedMonth,
      rangeFrom: periodStart,
      rangeTo: periodEnd,
      amount: periodOutstanding > 0 ? periodOutstanding : Math.max(0, balanceDue),
    }),
    [selectedCustomer, periodOutstanding, quickScope, selectedMonth, periodStart, periodEnd, balanceDue]
  );

  const handleQuickModeChange = (mode: PaymentMode) => {
    // A split payment needs the breakdown fields, which only the full form has.
    if (mode === 'mixed') { setIsPayModalOpen(true); return; }
    setQuickMode(mode);
  };

  const handleQuickPay = async () => {
    if (!selectedCustomer || !canGenerate) return;

    const amount = parseFloat(quickAmount) || 0;
    if (amount <= 0) { toast.error('Error', 'Enter an amount greater than 0'); return; }
    if (quickDate > today) { toast.error('Error', 'Future payment date not allowed'); return; }
    if (amount < periodOutstanding) {
      toast.error('Partial payment', 'Quick pay settles the whole period. Use More options for a partial amount.');
      return;
    }

    setIsRecording(true);
    try {
      const sequence =
        payments.filter((p) => p.date === quickDate && p.customerId === selectedCustomer.id).length + 1;

      await addPayment({
        customerId: selectedCustomer.id,
        amount,
        paymentMode: SINGLE_MODE_LABELS[quickMode],
        date: quickDate,
        referenceNumber: generateMeaningfulPaymentId(selectedCustomer, quickDate, sequence),
        ...buildPaymentScopeFields(quickScope, {
          month: selectedMonth,
          from: periodStart,
          to: periodEnd,
        }),
      });

      toast.success('Payment recorded', `${formatCurrency(amount)} — ${selectedCustomer.name}, ${periodLabel}`);
    } catch (err) {
      toast.error('Error', err instanceof Error ? err.message : 'Failed to record payment');
    } finally {
      setIsRecording(false);
    }
  };

  const handlePrint = () => window.print();

  const INVOICE_EXPORT_WIDTH = 800;
  const EXPORT_CANVAS_MAX_SIDE = 16384;
  const EXPORT_CANVAS_MAX_AREA = 16_000_000; // keeps exports safe on stricter mobile browsers
  const EXPORT_TARGET_PIXEL_RATIO = 2;

  const getSafeExportPixelRatio = (width: number, height: number): number => {
    const safeWidth = Math.max(width, 1);
    const safeHeight = Math.max(height, 1);
    const sideRatioLimit = Math.min(
      EXPORT_CANVAS_MAX_SIDE / safeWidth,
      EXPORT_CANVAS_MAX_SIDE / safeHeight
    );
    const areaRatioLimit = Math.sqrt(EXPORT_CANVAS_MAX_AREA / (safeWidth * safeHeight));
    const ratio = Math.min(EXPORT_TARGET_PIXEL_RATIO, sideRatioLimit, areaRatioLimit);
    return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  };

  const LIGHT_VARS: Record<string, string> = {
    '--bg': '#eef0f8',
    '--bg-elev': '#ffffff',
    '--bg-sunk': '#e2e5f0',
    '--bg-hover': '#d8dcea',
    '--bg-active': '#cdd2e3',
    '--border': '#c8cde2',
    '--border-strong': '#b6bdd4',
    '--text': '#181a2c',
    '--text-muted': '#535870',
    '--text-faint': '#8489a6',
    '--accent': 'oklch(0.50 0.19 265)',
    '--accent-hover': 'oklch(0.44 0.21 265)',
    '--accent-soft': 'oklch(0.93 0.04 265)',
    '--accent-border': 'oklch(0.82 0.09 265)',
    '--accent-text': 'oklch(0.36 0.19 265)',
    '--green': 'oklch(0.55 0.14 150)',
    '--green-soft': 'oklch(0.93 0.05 150)',
    '--green-border': 'oklch(0.82 0.09 150)',
    '--amber': 'oklch(0.67 0.15 75)',
    '--amber-soft': 'oklch(0.94 0.06 75)',
    '--amber-border': 'oklch(0.83 0.10 75)',
    '--red': 'oklch(0.55 0.20 25)',
    '--red-soft': 'oklch(0.94 0.04 25)',
    '--red-border': 'oklch(0.84 0.08 25)',
  };

  const renderInvoicePngBlob = async (sourceNode: HTMLDivElement): Promise<Blob> => {
    const exportHost = document.createElement('div');
    exportHost.style.position = 'fixed';
    exportHost.style.left = '-100000px';
    exportHost.style.top = '0';
    exportHost.style.opacity = '0';
    exportHost.style.pointerEvents = 'none';
    exportHost.style.zIndex = '-1';
    exportHost.style.margin = '0';
    exportHost.style.padding = '0';
    exportHost.style.background = '#ffffff';
    // Force light-theme CSS variables so the PNG looks correct regardless of the active theme
    for (const [k, v] of Object.entries(LIGHT_VARS)) {
      exportHost.style.setProperty(k, v);
    }

    const exportNode = sourceNode.cloneNode(true) as HTMLDivElement;
    exportNode.style.width = `${INVOICE_EXPORT_WIDTH}px`;
    exportNode.style.maxWidth = `${INVOICE_EXPORT_WIDTH}px`;
    exportNode.style.margin = '0';
    exportNode.style.boxShadow = 'none';
    exportNode.style.borderRadius = '0';

    exportHost.appendChild(exportNode);
    document.body.appendChild(exportHost);

    // Wait two animation frames so the browser finishes layout before measuring
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

    try {
      const exportWidth = Math.ceil(exportNode.scrollWidth || exportNode.clientWidth || INVOICE_EXPORT_WIDTH);
      const exportHeight = Math.ceil(exportNode.scrollHeight || exportNode.clientHeight || 1);
      const pixelRatio = getSafeExportPixelRatio(exportWidth, exportHeight);

      const { toBlob } = await import('html-to-image');

      const blob = await toBlob(exportNode, {
        backgroundColor: '#ffffff',
        cacheBust: true,
        width: exportWidth,
        height: exportHeight,
        canvasWidth: exportWidth,
        canvasHeight: exportHeight,
        pixelRatio,
      });

      if (!blob) throw new Error('Unable to generate PNG');
      return blob;
    } finally {
      document.body.removeChild(exportHost);
    }
  };

  const buildShareFileNameBase = () => {
    const cust = (selectedCustomer?.shortCode || selectedCustomer?.name || 'customer')
      .replace(/\s+/g, '-')
      .toLowerCase();
    return isMonthPeriod
      ? `invoice-${cust}-${selectedMonth || today.substring(0, 7)}`
      : `invoice-${cust}-${periodStart}_${periodEnd}`;
  };

  const handleShareWhatsAppPng = async () => {
    if (!invoiceRef.current || !canGenerate) return;
    try {
      const blob = await renderInvoicePngBlob(invoiceRef.current);
      const file = new File([blob], `${buildShareFileNameBase()}.png`, { type: 'image/png' });

      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: 'SLW Invoice',
          text: `${selectedCustomer?.name || 'Customer'} invoice (${periodLabel})`,
        });
        return;
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      window.open(
        `https://wa.me/?text=${encodeURIComponent(`Invoice ready: ${selectedCustomer?.name || ''} (${periodLabel}). PNG downloaded, please attach it in WhatsApp.`)}`,
        '_blank'
      );
      toast.info('WhatsApp', 'PNG downloaded. Attach it in WhatsApp.');
    } catch (err) {
      console.error('[PNG export]', err);
      toast.error('Error', err instanceof Error ? err.message : 'Failed to prepare PNG for WhatsApp');
    }
  };

  const handleShareWhatsAppPdf = () => {
    if (!canGenerate) return;
    window.print();
    window.setTimeout(() => {
      window.open(
        `https://wa.me/?text=${encodeURIComponent(`Invoice ready: ${selectedCustomer?.name || ''} (${periodLabel}). Save as PDF from print and attach in WhatsApp.`)}`,
        '_blank'
      );
    }, 300);
    toast.info('PDF Share', 'Use Print -> Save as PDF, then attach in WhatsApp.');
  };

  const handleDownloadPdf = async () => {
    if (!canGenerate || !selectedCustomer) return;
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable'),
    ]);
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageW = doc.internal.pageSize.getWidth();
    const margin = 14;

    // Header
    doc.setFontSize(16);
    doc.setFont('helvetica', 'bold');
    doc.text('Siva Lathe Works', margin, 18);
    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    doc.text('Tax Invoice', pageW - margin, 18, { align: 'right' });

    // Invoice meta
    doc.setFontSize(10);
    doc.setFont('helvetica', 'bold');
    doc.text(selectedCustomer.name, margin, 28);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(`Invoice No: ${invoiceNumber}`, pageW - margin, 24, { align: 'right' });
    doc.text(`Period: ${periodLabel}`, pageW - margin, 30, { align: 'right' });
    doc.text(`Date: ${formatDate(today)}`, pageW - margin, 36, { align: 'right' });

    // Divider
    doc.setDrawColor(200, 200, 200);
    doc.line(margin, 42, pageW - margin, 42);

    // Jobs table
    const tableRows = periodJobs.map((j, idx) => {
      const isSpot = j.isSpotWork || j.workMode === 'Spot';
      let workLabel = resolveWorkLabel(j, workTypes);
      if (isSpot) workLabel += ' [SPOT WORK]';
      if (j.notes) workLabel += `\n${j.notes}`;
      return [
        String(idx + 1),
        formatDate(j.date),
        j.billNo || j.dcNo || '-',
        workLabel,
        String(j.quantity),
        formatCurrency(getJobFinalBillValue(j)),
      ];
    });

    autoTable(doc, {
      startY: 46,
      head: [['#', 'Date', 'Bill/DC', 'Work Type', 'Qty', 'Amount']],
      body: tableRows,
      margin: { left: margin, right: margin },
      styles: { fontSize: 8, cellPadding: 2 },
      headStyles: { fillColor: [17, 17, 15], textColor: 255, fontStyle: 'bold' },
      columnStyles: { 5: { halign: 'right' } },
    });

    const finalY =
      ((doc as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 46) + 6;

    // Totals block
    const totalsX = pageW - margin - 60;
    let ty = finalY;
    const addTotalRow = (label: string, value: string, bold = false) => {
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setFontSize(9);
      doc.text(label, totalsX, ty);
      doc.text(value, pageW - margin, ty, { align: 'right' });
      ty += 6;
    };

    addTotalRow('Period Total', formatCurrency(periodTotal));
    if (!isDcGroup && !hidePreviousBalance && oldBalance > 0) {
      addTotalRow('Previous Balance', formatCurrency(oldBalance));
    }
    if (paymentsReceived > 0) {
      addTotalRow('Payments Received', `- ${formatCurrency(paymentsReceived)}`);
    }
    doc.setDrawColor(180, 180, 180);
    doc.line(totalsX, ty - 2, pageW - margin, ty - 2);
    addTotalRow('Balance Due', formatCurrency(balanceDue), true);

    // Footer
    doc.setFontSize(8);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(150);
    doc.text('Thank you for your business - Siva Lathe Works', margin, doc.internal.pageSize.getHeight() - 10);

    const fileName = `${buildShareFileNameBase()}.pdf`;
    doc.save(fileName);
    toast.success('PDF Downloaded', fileName);
  };

  return (
    <div className="inv-screen">
      {/* â”€â”€ Control panel â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */}
      <aside className="inv-sidebar no-print">
        <div className="inv-sidebar-header">
          <h1 className="inv-sidebar-title">Invoice</h1>
          <p className="inv-sidebar-sub">Generate customer invoices</p>
        </div>

        <div className="inv-field">
          <label className="inv-label">Customer</label>
          <SearchableSelect<Customer>
            items={eligibleCustomers}
            value={selectedCustomer}
            onChange={setSelectedCustomer}
            getKey={(c) => String(c.id)}
            getLabel={(c) => `${c.name} (${c.type})`}
            getSearchText={(c) => `${c.name} ${c.shortCode} ${c.type}`}
            placeholder="Select customer..."
            groupBy={(c) => c.type}
          />
          {selectedCustomer && (
            <div className="inv-customer-badge">
              <span className="inv-badge-code">{selectedCustomer.shortCode}</span>
              <span className="inv-badge-type">{selectedCustomer.type}</span>
              {(customerBalanceMap.get(selectedCustomer.id) ?? 0) > 0 && (
                <span className="inv-badge-bal">
                  {formatCurrency(customerBalanceMap.get(selectedCustomer.id) ?? 0)} due
                </span>
              )}
            </div>
          )}
        </div>

        {selectedCustomer && isMonthly && (
          <div className="inv-field">
            <label className="inv-label">Billing Period</label>
            <div className="inv-handler-filter" role="group" aria-label="Billing period type">
              {([['month', 'Month'], ['range', 'Date range']] as const).map(([mode, label]) => (
                <button key={mode} type="button"
                  className={`inv-handler-btn${monthlyPeriodMode === mode ? ' active' : ''}`}
                  aria-pressed={monthlyPeriodMode === mode}
                  onClick={() => handleMonthlyPeriodModeChange(mode)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        {selectedCustomer && isMonthPeriod && (
          <div className="inv-field">
            <label className="inv-label">Billing Month</label>
            <div className={`inv-month-highlight${selectedMonth === currentMonth ? ' is-current' : ''}`}>
              {selectedMonth === currentMonth ? 'Current billing month' : `Selected: ${getMonthLabel(selectedMonth)}`}
            </div>
            <div className="inv-month-row">
              <select
                className="inv-select inv-month-sel"
                aria-label="Billing month"
                value={selectedMonth.split('-')[1] ?? '01'}
                onChange={(e) =>
                  setSelectedMonth(`${selectedMonth.split('-')[0]}-${e.target.value}`)
                }
              >
                {['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].map(
                  (m, i) => (
                    <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>
                  )
                )}
              </select>
              <select
                className="inv-select inv-year-sel"
                aria-label="Billing year"
                value={selectedMonth.split('-')[0]}
                onChange={(e) =>
                  setSelectedMonth(`${e.target.value}-${selectedMonth.split('-')[1] ?? '01'}`)
                }
              >
                {Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - i).map((y) => (
                  <option key={y} value={String(y)}>{y}</option>
                ))}
              </select>
            </div>
          </div>
        )}

        {selectedCustomer && customerGroup === 'rmp' && (
          <div className="inv-field">
            <label className="inv-label">RMP Handler</label>
            <div className="inv-handler-filter">
              {(['all', ...RMP_HANDLERS] as const).map(h => (
                <button key={h} type="button"
                  className={`inv-handler-btn${rmpHandlerFilter === h ? ' active' : ''}`}
                  onClick={() => setRmpHandlerFilter(h)}>
                  {h === 'all' ? 'All' : h}
                </button>
              ))}
            </div>
          </div>
        )}

        {selectedCustomer && !isMonthPeriod && (
          <>
            <div className="inv-field">
              <label className="inv-label">From</label>
              <input
                type="date"
                className="inv-input"
                value={rangeFrom}
                max={rangeTo || today}
                aria-label="Start date"
                title="Start date"
                onChange={(e) => setRangeFrom(e.target.value)}
              />
            </div>
            <div className="inv-field">
              <label className="inv-label">To</label>
              <input
                type="date"
                className="inv-input"
                value={rangeTo}
                min={rangeFrom}
                max={today}
                aria-label="End date"
                title="End date"
                onChange={(e) => setRangeTo(e.target.value)}
              />
            </div>
          </>
        )}

        {canGenerate && unscopedPeriodPaymentCount > 0 && (
          <div className="inv-scope-warning no-print">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
              <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
            </svg>
            <span>
              {unscopedPeriodPaymentCount} payment{unscopedPeriodPaymentCount > 1 ? 's' : ''} in this period
              {' '}have no month scope — they are counted here by date.
              If they were for a different month, edit them and set the correct Month scope.
            </span>
          </div>
        )}

        {canGenerate && (
          <div className="inv-actions">
            <div className="inv-summary-grid">
              <div className="inv-summary-item">
                <span className="inv-summary-label">Entries</span>
                <span className="inv-summary-value">{periodJobs.length}</span>
              </div>
              <div className="inv-summary-item">
                <span className="inv-summary-label">Period</span>
                <span className="inv-summary-value numeric">{formatCurrency(periodTotal)}</span>
              </div>
              {!isDcGroup && !hidePreviousBalance && oldBalance > 0 && (
                <div className="inv-summary-item inv-summary-alert">
                  <span className="inv-summary-label">Old Balance</span>
                  <span className="inv-summary-value numeric">{formatCurrency(oldBalance)}</span>
                </div>
              )}
              <div className="inv-summary-item inv-summary-total">
                <span className="inv-summary-label">Balance Due</span>
                <span className="inv-summary-value numeric">{formatCurrency(balanceDue)}</span>
              </div>
            </div>

            {balanceDue > 0 && (
              <div className="inv-pay">
                <div className="inv-pay-head">
                  <span className="inv-pay-title">Record Payment</span>
                  <span className="inv-pay-scope">
                    {isMonthPeriod ? getMonthLabel(selectedMonth) : `${formatDateShort(periodStart)} – ${formatDateShort(periodEnd)}`}
                  </span>
                </div>

                {periodOutstanding > 0 ? (
                  <>
                    <div className="inv-pay-row">
                      <input
                        type="number"
                        className="inv-input inv-pay-amt"
                        value={quickAmount}
                        onChange={(e) => setQuickAmount(e.target.value)}
                        min="0"
                        step="0.01"
                        aria-label="Payment amount"
                        title="Payment amount"
                      />
                      <input
                        type="date"
                        className="inv-input inv-pay-date"
                        value={quickDate}
                        max={today}
                        onChange={(e) => setQuickDate(e.target.value)}
                        aria-label="Payment date"
                        title="Payment date"
                      />
                    </div>

                    <PaymentModeGroup value={quickMode} onChange={handleQuickModeChange} disabled={isRecording} />

                    <button
                      type="button"
                      className="inv-pay-btn"
                      onClick={() => void handleQuickPay()}
                      disabled={isRecording}
                    >
                      {isRecording ? 'Recording…' : `Record ${formatCurrency(parseFloat(quickAmount) || 0)}`}
                    </button>

                    {(parseFloat(quickAmount) || 0) > periodOutstanding ? (
                      <p className="inv-pay-warn">
                        That is more than this period's {formatCurrency(periodOutstanding)} of work. The whole amount
                        is credited here, so this period will read as over-collected and the older dues it was meant
                        for will stay open. Record the excess against its own period instead.
                      </p>
                    ) : (
                      <p className="inv-pay-note">
                        Credited to {isMonthPeriod ? getMonthLabel(selectedMonth) : 'this date range'} — the period of the
                        work it settles.
                        {!isDcGroup && !hidePreviousBalance && oldBalance > 0 &&
                          ` Old balance of ${formatCurrency(oldBalance)} is not included.`}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="inv-pay-note">
                    This period is fully settled. The {formatCurrency(balanceDue)} due is carried from earlier work —
                    record it against the period it belongs to.
                  </p>
                )}

                <button type="button" className="inv-pay-more" onClick={() => setIsPayModalOpen(true)}>
                  More options — mixed modes, partial amounts, notes
                </button>
              </div>
            )}

            <button type="button" className="inv-print-btn" onClick={handlePrint}>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="6 9 6 2 18 2 18 9" />
                <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                <rect x="6" y="14" width="12" height="8" />
              </svg>
              Export / Print
            </button>
            <button type="button" className="inv-print-btn" onClick={() => void handleDownloadPdf()}>
              Download PDF
            </button>
            <button type="button" className="inv-print-btn inv-share-btn" onClick={handleShareWhatsAppPng}>
              Share WhatsApp (PNG)
            </button>
            <button type="button" className="inv-print-btn inv-share-btn" onClick={handleShareWhatsAppPdf}>
              Share WhatsApp (PDF)
            </button>
          </div>
        )}
      </aside>

      {/* â”€â”€ Invoice canvas â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */}
      <div className="inv-canvas">
        {canGenerate ? (
          <div className="inv-doc" ref={invoiceRef}>
            {/* â”€â”€ Header â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */}
            <header className="inv-doc-header">
              <div className="inv-brand">
                <div className="inv-brand-mark" aria-hidden="true">SLW</div>
                <div className="inv-brand-info">
                  <p className="inv-company-name">SIVA LATHE WORKS</p>
                  <p className="inv-company-sub"></p>
                </div>
              </div>
              <div className="inv-doc-meta">
                <p className="inv-doc-title">INVOICE</p>
                <p className="inv-doc-number">{invoiceNumber}</p>
              </div>
            </header>
            <div className="inv-customer-date-row">
              <p className="inv-header-customer">
                CUSTOMER: {selectedCustomer.name}
                {periodLabel && <span className="inv-customer-period"> &nbsp;|&nbsp; {periodLabel}</span>}
              </p>
              <div className={`inv-bal-badge${balanceDue <= 0 ? ' inv-bal-settled' : ''}`}>
                <span className="inv-bal-tag">Balance Due</span>
                <span className="inv-bal-amt">
                  {balanceDue < 0
                    ? `Cr: ${formatCurrency(Math.abs(balanceDue))}`
                    : formatCurrency(balanceDue)}
                </span>
              </div>
            </div>

            <div className="inv-rule" />

            {/* â”€â”€ Default table (not RMP / WW / NM) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */}
            {!isDcGroup && (
              <>
                {!hidePreviousBalance && (
                  <div className={`inv-carry-row ${oldBalance < 0 ? 'inv-carry-credit' : oldBalance === 0 ? 'inv-carry-zero' : 'inv-carry-debit'}`}>
                    <div className="inv-carry-left">
                      <span className="inv-carry-tag">
                        {oldBalance < 0 ? 'ADVANCE / CREDIT' : 'PREVIOUS BALANCE'}
                      </span>
                      <span className="inv-carry-desc"></span>
                    </div>
                    <span className="inv-carry-value">
                      {oldBalance < 0
                        ? `(${formatCurrency(Math.abs(oldBalance))})`
                        : formatCurrency(oldBalance)}
                    </span>
                  </div>
                )}

                <table className="inv-table">
                  <thead>
                    <tr>
                      <th className="inv-th inv-col-date">Date</th>
                      <th className="inv-th inv-col-work">Work Description</th>
                      <th className="inv-th inv-col-qty inv-align-right">Qty</th>
                      <th className="inv-th inv-col-amt inv-align-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {periodJobs.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="inv-empty-cell">
                          No work entries for this period
                        </td>
                      </tr>
                    ) : (
                      periodJobs.map((job) => (
                        <tr key={job.id} className="inv-tr">
                          <td className="inv-td inv-col-date">{formatDateShort(job.date)}</td>
                          <td className="inv-td inv-col-work">
                            <span className="inv-work-name">{resolveWorkLabel(job, workTypes)}</span>
                            {(job.isSpotWork || job.workMode === 'Spot') && (
                              <span className="inv-spot-tag">SPOT WORK</span>
                            )}
                            {job.notes && (
                              <span className="inv-job-note">{job.notes}</span>
                            )}
                          </td>
                          <td className="inv-td inv-col-qty inv-align-right numeric">
                            {job.quantity ?? '-'}
                          </td>
                          <td className="inv-td inv-col-amt inv-align-right numeric">
                            {formatCurrency(getJobFinalBillValue(job))}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </>
            )}

            {/* â”€â”€ DC-group table (RMP / WW / NM) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */}
            {isDcGroup && (
              <table className="inv-table">
                <thead>
                  <tr>
                    <th className="inv-th inv-col-billno">Bill No</th>
                    <th className="inv-th inv-col-date">Date</th>
                    <th className="inv-th inv-col-dcno">DC No</th>
                    <th className="inv-th inv-col-vehicle">Vehicle No</th>
                    <th className="inv-th inv-col-wtype">Work Type</th>
                    <th className="inv-th inv-col-amt inv-align-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {periodJobs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="inv-empty-cell">
                        No work entries for this period
                      </td>
                    </tr>
                  ) : (
                    periodJobs.map((job) => (
                      <tr key={job.id} className="inv-tr">
                        <td className="inv-td inv-col-billno">{job.billNo || '-'}</td>
                        <td className="inv-td inv-col-date">{formatDateShort(job.date)}</td>
                        <td className="inv-td inv-col-dcno">{job.dcNo || '-'}</td>
                        <td className="inv-td inv-col-vehicle">{job.vehicleNo || '-'}</td>
                        <td className="inv-td inv-col-wtype">
                          <span className="inv-work-name">{resolveWorkLabel(job, workTypes)}</span>
                          {(job.isSpotWork || job.workMode === 'Spot') && (
                            <span className="inv-spot-tag">SPOT WORK</span>
                          )}
                          {job.notes && (
                            <span className="inv-job-note">{job.notes}</span>
                          )}
                        </td>
                        <td className="inv-td inv-col-amt inv-align-right numeric">
                          {formatCurrency(getJobFinalBillValue(job))}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {/* â”€â”€ Totals â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */}
            <div className="inv-totals">
              <div className="inv-total-row">
                <span className="inv-total-label">
                  {isMonthPeriod ? 'This Month' : 'This Period'} Total
                </span>
                <span className="inv-total-value numeric">{formatCurrency(periodTotal)}</span>
              </div>

              {/* Old balance line â€” default customers only */}
              {!isDcGroup && !hidePreviousBalance && oldBalance !== 0 && (
                <div className={`inv-total-row ${oldBalance < 0 ? 'inv-total-credit' : ''}`}>
                  <span className="inv-total-label">Previous Balance</span>
                  <span className="inv-total-value numeric">
                    {oldBalance < 0
                      ? `(${formatCurrency(Math.abs(oldBalance))})`
                      : formatCurrency(oldBalance)}
                  </span>
                </div>
              )}

              {paymentsReceived > 0 && (
                <div className="inv-total-row inv-total-credit">
                  <span className="inv-total-label">Payments Received</span>
                  <span className="inv-total-value numeric">
                    ({formatCurrency(paymentsReceived)})
                  </span>
                </div>
              )}

              <div className={`inv-total-row inv-total-grand${balanceDue <= 0 ? ' inv-total-grand-settled' : ''}`}>
                <span className="inv-total-label">Balance Due</span>
                <span className="inv-total-value numeric">{formatCurrency(balanceDue)}</span>
              </div>
            </div>

            {/* â”€â”€ Footer â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */}
            <footer className="inv-doc-footer">
              <p className="inv-footer-note">Thank you for your continued business.</p>
              <p className="inv-footer-generated">
                Invoice Date: {formatDate(today)} | Siva Lathe Works
              </p>
            </footer>
          </div>
        ) : (
          <div className="inv-empty-state no-print">
            <svg
              className="inv-empty-icon"
              width="48"
              height="48"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="16" y1="13" x2="8" y2="13" />
              <line x1="16" y1="17" x2="8" y2="17" />
              <polyline points="10 9 9 9 8 9" />
            </svg>
            <p className="inv-empty-title">No invoice generated</p>
            <p className="inv-empty-sub">
              {selectedCustomer
                ? 'Set a billing period to generate the invoice'
                : 'Select a customer and billing period to get started'}
            </p>
          </div>
        )}
      </div>

      <RecordPaymentModal
        isOpen={isPayModalOpen}
        onClose={() => setIsPayModalOpen(false)}
        prefill={payPrefill}
        lockCustomer
      />
    </div>
  );
}


