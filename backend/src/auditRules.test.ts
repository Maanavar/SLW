import type { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bodyOf, rowOf } from './testHelpers';

// Routes that enforce the money rules from the Dec 2026 audit. Every row is created under a
// throwaway customer and removed afterwards. Dates use 2031 so no real month lock applies.
const databaseName = (process.env.DATABASE_URL ?? '').split('?')[0].split('/').pop() ?? '';
const isDisposableDatabase = /test/i.test(databaseName);

describe('audit rules over HTTP', () => {
  let app: Awaited<ReturnType<typeof getApp>>;
  let cookie = '';
  let db: PrismaClient;
  const customerIds: number[] = [];
  let customerA = 0;
  let customerB = 0;
  let workerA = 0;
  let workerB = 0;

  async function getApp() {
    const { createApp } = await import('./app');
    return createApp();
  }

  function http() {
    return {
      get: (path: string) => request(app).get(path).set('Cookie', cookie),
      post: (path: string, body?: object) => request(app).post(path).set('Cookie', cookie).send(body),
      put: (path: string, body?: object) => request(app).put(path).set('Cookie', cookie).send(body),
      del: (path: string) => request(app).delete(path).set('Cookie', cookie),
    };
  }

  async function newCustomer(overrides: Record<string, unknown> = {}) {
    const res = await http().post('/api/customers', {
      name: `Audit Rules ${Date.now()}-${customerIds.length}`,
      shortCode: 'AUDRL',
      type: 'Monthly',
      ...overrides,
    });
    expect(res.status).toBe(201);
    customerIds.push(rowOf(res).id);
    return rowOf(res).id;
  }

  const job = (customerId: number, overrides: Record<string, unknown> = {}) => ({
    customerId,
    workTypeName: 'Turning',
    quantity: 1,
    amount: 1000,
    date: '2031-05-10',
    ...overrides,
  });

  beforeAll(async () => {
    process.env.NODE_ENV = process.env.NODE_ENV || 'test';
    process.env.ADMIN_API_KEY = process.env.ADMIN_API_KEY || 'test-admin-password';
    process.env.AUTH_SESSION_SECRET = process.env.AUTH_SESSION_SECRET || 'test-auth-secret';
    app = await getApp();
    db = (await import('./db/prisma')).prisma;

    const login = await request(app).post('/api/auth/login').send({ password: process.env.ADMIN_API_KEY });
    expect(login.status).toBe(200);
    cookie = ((login.headers['set-cookie'] as unknown as string[]) ?? []).find((c) => c.startsWith('slw_session=')) ?? '';

    customerA = await newCustomer({ hasCommission: true });
    customerB = await newCustomer({ hasCommission: true });
    const wa = await http().post('/api/commission-workers', {
      customerId: customerA, name: 'Worker A', shareType: 'percentage', shareValue: 100,
    });
    const wb = await http().post('/api/commission-workers', {
      customerId: customerB, name: 'Worker B', shareType: 'percentage', shareValue: 100,
    });
    workerA = rowOf(wa).id;
    workerB = rowOf(wb).id;
  }, 30_000);

  afterAll(async () => {
    await db.commissionPayment.deleteMany({
      where: { OR: [{ customerId: { in: customerIds } }, { agentName: 'Audit Agent' }] },
    });
    await db.payment.deleteMany({ where: { customerId: { in: customerIds } } });
    await db.job.deleteMany({ where: { customerId: { in: customerIds } } });
    await db.tdsRemittance.deleteMany({ where: { challanNumber: 'AUDIT-TEST' } });
    await db.monthLock.deleteMany({ where: { monthKey: { in: ['2031-06', '2031-07', '2031-10'] } } });
    await db.expense.deleteMany({ where: { description: 'bin-test' } });
    await db.commissionWorker.deleteMany({ where: { customerId: { in: customerIds } } });
    await db.customer.deleteMany({ where: { id: { in: customerIds } } });
  });

  describe('C1 money serialisation', () => {
    it('returns Decimal amounts as numbers, so client-side sums add', async () => {
      const a = await http().post('/api/expenses', { category: 'Rent', description: 'a', amount: 1250.5, date: '2031-05-03' });
      const b = await http().post('/api/expenses', { category: 'EB', description: 'b', amount: 300, date: '2031-05-04' });
      expect(a.status).toBe(201);
      expect(typeof rowOf(a).amount).toBe('number');
      expect(rowOf(a).amount + rowOf(b).amount).toBe(1550.5);
      await http().del(`/api/expenses/${rowOf(a).id}`);
      await http().del(`/api/expenses/${rowOf(b).id}`);
    });

    it('lets an expense be edited without resending its amount', async () => {
      const created = await http().post('/api/expenses', { category: 'Fuel', description: 'x', amount: 90, date: '2031-05-05' });
      const updated = await http().put(`/api/expenses/${rowOf(created).id}`, { description: 'renamed' });
      expect(updated.status).toBe(200);
      expect(rowOf(updated).amount).toBe(90);
      await http().del(`/api/expenses/${rowOf(created).id}`);
    });
  });

  describe('H5 job consistency', () => {
    it('rejects a card settlement larger than the bill', async () => {
      const res = await http().post('/api/jobs', job(customerA, { commissionAmount: 100, paidAmount: 1200 }));
      expect(res.status).toBe(400);
    });

    it('zeroes a worker commission on agent work and derives the payment status', async () => {
      const res = await http().post('/api/jobs', job(customerA, {
        jobFlowType: 'agent_work', commissionAmount: 500, agentCommissionAmount: 100, agentTdsAmount: 10,
        paidAmount: 0, paymentStatus: 'Paid',
      }));
      expect(res.status).toBe(201);
      expect(rowOf(res).commissionAmount).toBe(0);
      expect(rowOf(res).paymentStatus).toBe('Pending');
    });

    it('rejects agent commission plus TDS above the card total in a bulk save', async () => {
      const res = await http().post('/api/jobs/bulk', {
        jobs: [job(customerA, { jobCardId: 'AUD-CARD-1', jobFlowType: 'agent_work', agentCommissionAmount: 950, agentTdsAmount: 100 })],
      });
      expect(res.status).toBe(400);
    });

    it('rejects a commission worker who belongs to another customer', async () => {
      const res = await http().post('/api/jobs', job(customerA, { commissionWorkerId: workerB }));
      expect(res.status).toBe(400);
    });

    it('still lets a bill be lowered under an existing settlement', async () => {
      const created = await http().post('/api/jobs', job(customerA, { paidAmount: 1000 }));
      expect(rowOf(created).paymentStatus).toBe('Paid');
      const lowered = await http().put(`/api/jobs/${rowOf(created).id}`, { amount: 900 });
      expect(lowered.status).toBe(200);
    });

    it('keeps one winner when two saves race for the same bill number (M2)', async () => {
      const billed = await newCustomer({ hasBillNo: true, shortCode: 'AUDBL' });
      const billNo = `AUD-${Date.now()}`;
      const results = await Promise.all([
        http().post('/api/jobs', job(billed, { billNo, jobCardId: 'AUD-RACE-1' })),
        http().post('/api/jobs', job(billed, { billNo, jobCardId: 'AUD-RACE-2' })),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    });
  });

  describe('H4 commission payouts', () => {
    it('rejects a zero amount', async () => {
      const res = await http().post('/api/commission-payments', { workerId: workerA, customerId: customerA, amount: 0, date: '2031-05-20' });
      expect(res.status).toBe(400);
    });

    it('rejects an unknown worker and a worker of another customer', async () => {
      const unknown = await http().post('/api/commission-payments', { workerId: 999_999_999, customerId: customerA, amount: 10, date: '2031-05-20' });
      expect(unknown.status).toBe(404);
      const wrong = await http().post('/api/commission-payments', { workerId: workerB, customerId: customerA, amount: 10, date: '2031-05-20' });
      expect(wrong.status).toBe(400);
    });

    it('takes the worker name from the worker record, not the client', async () => {
      const res = await http().post('/api/commission-payments', {
        workerId: workerA, workerName: 'Someone Else', customerId: customerA, amount: 10, date: '2031-05-20',
      });
      expect(res.status).toBe(201);
      expect(rowOf(res).workerName).toBe('Worker A');
    });

    it('refuses to pay the same job twice, or a job that is not the worker’s', async () => {
      const mine = await http().post('/api/jobs', job(customerA, { commissionAmount: 50, commissionWorkerId: workerA }));
      const other = await http().post('/api/jobs', job(customerA));

      const first = await http().post('/api/commission-payments', { workerId: workerA, customerId: customerA, jobIds: [rowOf(mine).id], amount: 50, date: '2031-05-21' });
      expect(first.status).toBe(201);

      const again = await http().post('/api/commission-payments', { workerId: workerA, customerId: customerA, jobIds: [rowOf(mine).id], amount: 50, date: '2031-05-22' });
      expect(again.status).toBe(409);

      const notMine = await http().post('/api/commission-payments', { workerId: workerA, customerId: customerA, jobIds: [rowOf(other).id], amount: 50, date: '2031-05-22' });
      expect(notMine.status).toBe(400);
    });

    it('records an agent payout that has no worker or customer, and keeps it out of worker lookups', async () => {
      const res = await http().post('/api/commission-payments', {
        paymentType: 'agent', agentName: 'Audit Agent', workerId: -1, customerId: 0, workerName: 'Audit Agent',
        jobIds: [], amount: 1234.5, date: '2031-05-23',
      });
      expect(res.status).toBe(201);
      expect(rowOf(res)).toMatchObject({ paymentType: 'agent', agentName: 'Audit Agent', workerId: 0, customerId: 0, amount: 1234.5 });

      const missingName = await http().post('/api/commission-payments', { paymentType: 'agent', amount: 10, date: '2031-05-23' });
      expect(missingName.status).toBe(400);
      const noWorker = await http().post('/api/commission-payments', { amount: 10, date: '2031-05-23' });
      expect(noWorker.status).toBe(400);

      const forWorker = await http().get(`/api/commission-payments?workerId=${workerA}`);
      expect((forWorker.body as Array<{ paymentType: string }>).every((p) => p.paymentType === 'worker')).toBe(true);

      const renamed = await http().put(`/api/commission-payments/${rowOf(res).id}`, { notes: 'cash' });
      expect(renamed.status).toBe(200);
      expect(rowOf(renamed).paymentType).toBe('agent');
    });

    it('persists the agent flag on a commission worker', async () => {
      const created = await http().post('/api/commission-workers', {
        customerId: customerA, name: 'Agent Worker', shareType: 'percentage', shareValue: 100, isAgent: true,
      });
      expect(rowOf(created).isAgent).toBe(true);
      const plain = await http().post('/api/commission-workers', {
        customerId: customerA, name: 'Plain Worker', shareType: 'percentage', shareValue: 100,
      });
      expect(rowOf(plain).isAgent).toBe(false);
    });

    it('has the database itself refuse a job that points at a worker that does not exist', async () => {
      const created = await http().post('/api/jobs', job(customerA));
      await expect(
        db.job.update({ where: { id: rowOf(created).id }, data: { commissionWorkerId: 999_999_999 } })
      ).rejects.toMatchObject({ code: 'P2003' });
    });

    it('does not let a worker with history be deleted', async () => {
      const res = await http().del(`/api/commission-workers/${workerA}`);
      expect(res.status).toBe(409);
    });
  });

  describe('H3 month locks', () => {
    it('blocks commission payouts, TDS deposits and balance edits inside a locked month', async () => {
      const lock = await http().post('/api/admin/month-locks', { monthKey: '2031-06' });
      expect(lock.status).toBe(201);
      try {
        await http().post('/api/jobs', job(customerB, { date: '2031-05-30' }));
        const inLockedMonth = await db.job.create({
          data: { customerId: customerB, workTypeName: 'Turning', quantity: 1, amount: 100, date: '2031-06-10' },
        });
        expect(inLockedMonth.id).toBeGreaterThan(0);

        const payout = await http().post('/api/commission-payments', { workerId: workerB, customerId: customerB, amount: 10, date: '2031-06-15' });
        expect(payout.status).toBe(423);

        const tds = await http().post('/api/tds-remittances', {
          amount: 10, date: '2031-06-15', periodFrom: '2031-05-01', periodTo: '2031-05-31', challanNumber: 'AUDIT-TEST',
        });
        expect(tds.status).toBe(423);

        const balance = await http().put(`/api/customers/${customerB}`, { openingBalance: 500 });
        expect(balance.status).toBe(423);

        const unrelatedEdit = await http().put(`/api/customers/${customerB}`, { notes: 'still editable' });
        expect(unrelatedEdit.status).toBe(200);
      } finally {
        await http().del('/api/admin/month-locks/2031-06');
      }
    });

    it('lifts only the months an override names, and everything when it names none', async () => {
      const tds = (date: string) => http().post('/api/tds-remittances', {
        amount: 10, date, periodFrom: '2031-10-01', periodTo: '2031-10-31', challanNumber: 'AUDIT-TEST',
      });
      expect((await http().post('/api/admin/month-locks', { monthKey: '2031-11' })).status).toBe(201);
      expect((await http().post('/api/admin/month-locks', { monthKey: '2031-12' })).status).toBe(201);
      try {
        const badMonth = await http().post('/api/admin/month-locks/override', {
          minutes: 5, reason: 'scoped override test', monthKeys: ['2031-13'],
        });
        expect(badMonth.status).toBe(400);

        const scoped = await http().post('/api/admin/month-locks/override', {
          minutes: 5, reason: 'scoped override test', monthKeys: ['2031-11'],
        });
        expect(scoped.status).toBe(200);
        expect(bodyOf(scoped).monthKeys).toEqual(['2031-11']);
        expect((await tds('2031-12-05')).status).toBe(423);
        expect((await tds('2031-11-05')).status).toBe(201);

        const all = await http().post('/api/admin/month-locks/override', { minutes: 5, reason: 'scoped override test' });
        expect(bodyOf(all).monthKeys).toBeNull();
        expect((await tds('2031-12-05')).status).toBe(201);
        expect((await http().del('/api/admin/month-locks/override')).status).toBe(204);
        expect((bodyOf(await http().get('/api/admin/month-locks')).override as { active: boolean }).active).toBe(false);
        expect((await tds('2031-12-06')).status).toBe(423);
      } finally {
        await http().del('/api/admin/month-locks/override');
        await http().del('/api/admin/month-locks/2031-11');
        await http().del('/api/admin/month-locks/2031-12');
      }
    });

    it('stores challan 281 identifiers and rejects malformed ones', async () => {
      const base = { amount: 10, date: '2031-08-15', periodFrom: '2031-07-01', periodTo: '2031-07-31', challanNumber: 'AUDIT-TEST' };
      const bad = await http().post('/api/tds-remittances', { ...base, bsrCode: '12AB567' });
      expect(bad.status).toBe(400);
      const badSerial = await http().post('/api/tds-remittances', { ...base, challanSerialNo: '123456' });
      expect(badSerial.status).toBe(400);
      const ok = await http().post('/api/tds-remittances', { ...base, bsrCode: '0510308', challanSerialNo: '00123' });
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({ bsrCode: '0510308', challanSerialNo: '00123' });
    });

    it('allows a TDS deposit in an unlocked month', async () => {
      const tds = await http().post('/api/tds-remittances', {
        amount: 10, date: '2031-07-15', periodFrom: '2031-06-01', periodTo: '2031-06-30', challanNumber: 'AUDIT-TEST',
      });
      expect(tds.status).toBe(201);
    });
  });

  describe('P1 recently deleted', () => {
    type Listed = { logId: number; entityType: string; entityId: number };
    const listed = async () => (await http().get('/api/recently-deleted')).body as Listed[];
    const logFor = (items: Listed[], entityType: string, entityId: number) =>
      items.find((item) => item.entityType === entityType && item.entityId === entityId);

    it('puts a deleted job, payment and expense back with the same ids and amounts', async () => {
      const j = rowOf(await http().post('/api/jobs', job(customerA, { amount: 1234.5, date: '2031-09-05' })));
      const p = rowOf(await http().post('/api/payments', { customerId: customerA, amount: 500.25, date: '2031-09-06', paymentMode: 'Cash' }));
      const e = rowOf(await http().post('/api/expenses', { category: 'Rent', description: 'bin-test', amount: 77.5, date: '2031-09-07' }));
      expect((await http().del(`/api/jobs/${j.id}`)).status).toBe(204);
      expect((await http().del(`/api/payments/${p.id}`)).status).toBe(204);
      expect((await http().del(`/api/expenses/${e.id}`)).status).toBe(204);

      const items = await listed();
      for (const [type, id] of [['JOB', j.id], ['PAYMENT', p.id], ['EXPENSE', e.id]] as const) {
        const entry = logFor(items, type, id);
        expect(entry, `${type} ${id} listed`).toBeTruthy();
        const restored = await http().post(`/api/recently-deleted/${entry?.logId}/restore`);
        expect(restored.status).toBe(201);
        expect(rowOf(restored).id).toBe(id);
        const again = await http().post(`/api/recently-deleted/${entry?.logId}/restore`);
        expect(again.status).toBe(409);
      }

      expect(rowOf(await http().get(`/api/jobs/${j.id}`)).amount).toBe(1234.5);
      expect(logFor(await listed(), 'JOB', j.id)).toBeUndefined();
    });

    it('will not restore into a locked month, or a job whose bill number was taken meanwhile', async () => {
      const e = rowOf(await http().post('/api/expenses', { category: 'Rent', description: 'bin-test', amount: 10, date: '2031-10-03' }));
      await http().del(`/api/expenses/${e.id}`);
      const entry = logFor(await listed(), 'EXPENSE', e.id);
      expect((await http().post('/api/admin/month-locks', { monthKey: '2031-10' })).status).toBe(201);
      try {
        expect((await http().post(`/api/recently-deleted/${entry?.logId}/restore`)).status).toBe(423);
      } finally {
        await http().del('/api/admin/month-locks/2031-10');
      }

      const billed = await newCustomer({ hasBillNo: true });
      const first = rowOf(await http().post('/api/jobs', job(billed, { billNo: 'BIN-77', jobCardId: 'BIN-CARD-1' })));
      await http().del(`/api/jobs/${first.id}`);
      const second = await http().post('/api/jobs', job(billed, { billNo: 'BIN-77', jobCardId: 'BIN-CARD-2' }));
      expect(second.status).toBe(201);
      const gone = logFor(await listed(), 'JOB', first.id);
      expect((await http().post(`/api/recently-deleted/${gone?.logId}/restore`)).status).toBe(409);
    });
  });

  describe('P6 destructive admin actions need a reason', () => {
    it('refuses to lift month locks or restore a backup without one', async () => {
      const noReason = await http().post('/api/admin/month-locks/override', { minutes: 5 });
      expect(noReason.status).toBe(400);
      const shortReason = await http().post('/api/admin/month-locks/override', { minutes: 5, reason: 'x' });
      expect(shortReason.status).toBe(400);
      const restore = await http().post('/api/admin/backups/restore', { fileName: 'slw-backup-none.json' });
      expect(restore.status).toBe(400);
    });
  });

  describe('H7 opening balance', () => {
    it('accepts a negative opening balance for a customer in credit', async () => {
      const id = await newCustomer({ openingBalance: -250 });
      const res = await http().get(`/api/customers/${id}`);
      expect(rowOf(res).openingBalance).toBe(-250);
    });
  });

  describe('M10/M11 payments', () => {
    const pay = (overrides: Record<string, unknown> = {}) => ({
      customerId: customerA, amount: 1000, date: '2031-05-12', paymentMode: 'Cash', ...overrides,
    });

    it('answers an unknown customer with 404, not 500', async () => {
      expect((await http().post('/api/payments', pay({ customerId: 999_999_999 }))).status).toBe(404);
    });

    it('rejects a breakdown that does not add up to the amount', async () => {
      const res = await http().post('/api/payments', pay({ paymentMode: 'Mixed', breakdown: { cash: 600, upi: 300 } }));
      expect(res.status).toBe(400);
    });

    it('rejects a month scope combined with a date scope, and a malformed month', async () => {
      expect((await http().post('/api/payments', pay({ paymentForMonth: '2031-05', paymentForDate: '2031-05-05' }))).status).toBe(400);
      expect((await http().post('/api/payments', pay({ paymentForMonth: 'May 2031' }))).status).toBe(400);
    });

    it('switches a range-scoped payment to a month without the client clearing the old fields', async () => {
      const created = await http().post('/api/payments', pay({ paymentForFromDate: '2031-05-01', paymentForDate: '2031-05-07' }));
      expect(created.status).toBe(201);
      const updated = await http().put(`/api/payments/${rowOf(created).id}`, { paymentForMonth: '2031-05' });
      expect(updated.status).toBe(200);
      expect(rowOf(updated).paymentForMonth).toBe('2031-05');
      expect(rowOf(updated).paymentForDate).toBeNull();
      expect(rowOf(updated).paymentForFromDate).toBeNull();
    });
  });

  describe.skipIf(!isDisposableDatabase)('C4 bulk payment delete (wipes every voucher, so disposable DB only)', () => {
    it('removes vouchers but leaves card settlements on jobs alone', async () => {
      const settled = await http().post('/api/jobs', job(customerA, { paidAmount: 400 }));
      await http().post('/api/payments', {
        customerId: customerA, amount: 100, date: '2031-05-13', paymentMode: 'Cash',
      });

      const res = await http().del('/api/payments?all=true');
      expect(res.status).toBe(200);
      expect(await db.payment.count({ where: { customerId: customerA } })).toBe(0);

      const after = await http().get(`/api/jobs/${rowOf(settled).id}`);
      expect(rowOf(after).paidAmount).toBe(400);
      expect(rowOf(after).paymentStatus).toBe('Partially Paid');
    });
  });
});
