import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bodyOf } from './testHelpers';

const TEST_DATE = '2026-05-05';

describe('payments CRUD', () => {
  let app: Awaited<ReturnType<typeof getApp>>;
  let client: ReturnType<typeof request.agent>;
  let sessionCookie: string;
  let testCustomerId = 0;
  let testPaymentId = 0;

  async function getApp() {
    const { createApp } = await import('./app');
    return createApp();
  }

  function extractSessionCookie(headers: Record<string, unknown>): string {
    const raw = headers['set-cookie'] as unknown;
    const cookies = Array.isArray(raw)
      ? (raw as string[]).filter((c) => typeof c === 'string')
      : [];
    return cookies.find((c) => c.startsWith('slw_session=')) ?? '';
  }

  beforeAll(async () => {
    process.env.NODE_ENV = process.env.NODE_ENV || 'test';
    process.env.DATABASE_URL =
      process.env.DATABASE_URL || 'postgresql://test:test@localhost:5432/testdb';
    process.env.ADMIN_API_KEY = process.env.ADMIN_API_KEY || 'test-admin-password';
    process.env.AUTH_SESSION_SECRET =
      process.env.AUTH_SESSION_SECRET || 'test-auth-secret';
    process.env.AUTH_SESSION_HOURS = process.env.AUTH_SESSION_HOURS || '12';

    app = await getApp();
    client = request.agent(app);

    const loginRes = await client
      .post('/api/auth/login')
      .send({ password: process.env.ADMIN_API_KEY });
    expect(loginRes.status).toBe(200);
    sessionCookie = extractSessionCookie(loginRes.headers);
    expect(sessionCookie).toBeTruthy();

    const customerRes = await client
      .post('/api/customers')
      .set('Cookie', sessionCookie)
      .send({ name: '__vitest_payments_customer__', shortCode: 'VITPC', type: 'Monthly' });
    expect(customerRes.status).toBe(201);
    testCustomerId = bodyOf(customerRes).id as number;
  }, 30_000);

  afterAll(async () => {
    if (testPaymentId) {
      await client.delete(`/api/payments/${testPaymentId}`).set('Cookie', sessionCookie);
    }
    if (testCustomerId) {
      await client.delete(`/api/customers/${testCustomerId}`).set('Cookie', sessionCookie);
    }
  });

  it('rejects a payment with a negative amount (400)', async () => {
    const res = await client
      .post('/api/payments')
      .set('Cookie', sessionCookie)
      .send({
        customerId: testCustomerId,
        amount: -50,
        date: TEST_DATE,
        paymentMode: 'Cash',
      });
    expect(res.status).toBe(400);
  });

  it('rejects a payment with an invalid date format (400)', async () => {
    const res = await client
      .post('/api/payments')
      .set('Cookie', sessionCookie)
      .send({
        customerId: testCustomerId,
        amount: 100,
        date: '05-05-2026',
        paymentMode: 'Cash',
      });
    expect(res.status).toBe(400);
  });

  it('creates a payment (POST /api/payments → 201)', async () => {
    const res = await client
      .post('/api/payments')
      .set('Cookie', sessionCookie)
      .send({
        customerId: testCustomerId,
        amount: 1500,
        date: TEST_DATE,
        paymentMode: 'Cash',
        notes: 'vitest test payment',
      });
    expect(res.status).toBe(201);
    expect(bodyOf(res).customerId).toBe(testCustomerId);
    expect(Number(bodyOf(res).amount)).toBe(1500);
    expect(bodyOf(res).paymentMode).toBe('Cash');
    expect(typeof bodyOf(res).id).toBe('number');
    testPaymentId = bodyOf(res).id as number;
  });

  it('lists payments filtered by customer (GET /api/payments?customerId → 200)', async () => {
    const res = await client
      .get(`/api/payments?customerId=${testCustomerId}`)
      .set('Cookie', sessionCookie);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    const found = (res.body as Array<{ id: number }>).find((p) => p.id === testPaymentId);
    expect(found).toBeDefined();
  });

  it('returns paginated payments with correct envelope shape (GET /api/payments/page → 200)', async () => {
    const res = await client
      .get(`/api/payments/page?customerId=${testCustomerId}&limit=10&offset=0`)
      .set('Cookie', sessionCookie);
    expect(res.status).toBe(200);
    expect(typeof bodyOf(res).total).toBe('number');
    expect(Array.isArray(bodyOf(res).items)).toBe(true);
  });

  it('reads back the single payment (GET /api/payments/:id → 200)', async () => {
    const res = await client
      .get(`/api/payments/${testPaymentId}`)
      .set('Cookie', sessionCookie);
    expect(res.status).toBe(200);
    expect(bodyOf(res).id).toBe(testPaymentId);
    expect(bodyOf(res).paymentMode).toBe('Cash');
    expect(Number(bodyOf(res).amount)).toBe(1500);
  });

  it('updates the payment amount (PUT /api/payments/:id → 200)', async () => {
    const res = await client
      .put(`/api/payments/${testPaymentId}`)
      .set('Cookie', sessionCookie)
      .send({ amount: 2000 });
    expect(res.status).toBe(200);
    expect(Number(bodyOf(res).amount)).toBe(2000);
    expect(bodyOf(res).id).toBe(testPaymentId);
  });

  it('returns 404 for a non-existent payment id', async () => {
    const res = await client
      .get('/api/payments/999999999')
      .set('Cookie', sessionCookie);
    expect(res.status).toBe(404);
  });

  it('deletes the payment (DELETE /api/payments/:id → 204)', async () => {
    const res = await client
      .delete(`/api/payments/${testPaymentId}`)
      .set('Cookie', sessionCookie);
    expect(res.status).toBe(204);
  });

  it('returns 404 after deletion (GET /api/payments/:id → 404)', async () => {
    const res = await client
      .get(`/api/payments/${testPaymentId}`)
      .set('Cookie', sessionCookie);
    expect(res.status).toBe(404);
    testPaymentId = 0;
  });

  it('saves an advance, and turns it into an ordinary payment once it is given a month', async () => {
    const created = await client.post('/api/payments').set('Cookie', sessionCookie)
      .send({ customerId: testCustomerId, amount: 500, date: TEST_DATE, paymentMode: 'Cash', isAdvance: true });
    expect(created.status).toBe(201);
    expect(bodyOf(created).isAdvance).toBe(true);
    const url = `/api/payments/${String(bodyOf(created).id)}`;

    const edited = await client.put(url).set('Cookie', sessionCookie).send({ amount: 600 });
    expect(bodyOf(edited).isAdvance).toBe(true);

    const both = await client.put(url).set('Cookie', sessionCookie)
      .send({ isAdvance: true, paymentForMonth: '2026-05' });
    expect(both.status).toBe(400);

    const scoped = await client.put(url).set('Cookie', sessionCookie).send({ paymentForMonth: '2026-05' });
    expect(bodyOf(scoped)).toMatchObject({ isAdvance: false, paymentForMonth: '2026-05' });

    const back = await client.put(url).set('Cookie', sessionCookie).send({
      isAdvance: true, paymentForMonth: null, paymentForDate: null, paymentForFromDate: null,
    });
    expect(bodyOf(back)).toMatchObject({ isAdvance: true, paymentForMonth: null });

    await client.delete(url).set('Cookie', sessionCookie);
  });

  it('refuses an advance tied to a month (400)', async () => {
    const res = await client.post('/api/payments').set('Cookie', sessionCookie).send({
      customerId: testCustomerId, amount: 500, date: TEST_DATE, paymentMode: 'Cash',
      isAdvance: true, paymentForMonth: '2026-05',
    });
    expect(res.status).toBe(400);
  });

  it('refuses an undated advance on the customer (400) but still accepts other edits', async () => {
    const url = `/api/customers/${testCustomerId}`;
    const undated = await client.put(url).set('Cookie', sessionCookie).send({ advanceBalance: 100 });
    expect(undated.status).toBe(400);
    const other = await client.put(url).set('Cookie', sessionCookie).send({ advanceBalance: 0, notes: 'ok' });
    expect(other.status).toBe(200);
  });
});
