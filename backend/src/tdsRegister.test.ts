import type { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bodyOf, rowOf } from './testHelpers';

// Dates use 2032 so no real data or month lock interferes. Everything created is removed afterwards.
const databaseName = (process.env.DATABASE_URL ?? '').split('?')[0].split('/').pop() ?? '';
const isDisposableDatabase = /test/i.test(databaseName);

interface RegisterRow {
  agentName: string;
  pan: string | null;
  tdsSection: string | null;
  amountCredited: number;
  tdsDeducted: number;
  ratePercent: number;
  warnings: string[];
}

describe.skipIf(!isDisposableDatabase)('agent master and TDS register', () => {
  let app: Awaited<ReturnType<typeof getApp>>;
  let cookie = '';
  let db: PrismaClient;
  let customerId = 0;

  async function getApp() {
    const { createApp } = await import('./app');
    return createApp();
  }

  const http = () => ({
    get: (path: string) => request(app).get(path).set('Cookie', cookie),
    post: (path: string, body?: object) => request(app).post(path).set('Cookie', cookie).send(body),
    put: (path: string, body?: object) => request(app).put(path).set('Cookie', cookie).send(body),
    del: (path: string) => request(app).delete(path).set('Cookie', cookie),
  });

  const agentJob = (agentName: string, date: string, overrides: Record<string, unknown> = {}) => ({
    customerId,
    workTypeName: 'Turning',
    quantity: 1,
    amount: 10000,
    date,
    jobFlowType: 'agent_work',
    agentName,
    agentCommissionAmount: 1000,
    agentTdsAmount: 90,
    ...overrides,
  });

  const register = async (from: string, to: string) => {
    const res = await http().get(`/api/tds-remittances/register?from=${from}&to=${to}`);
    expect(res.status).toBe(200);
    return res.body as {
      rows: RegisterRow[];
      remittances: unknown[];
      summary: Record<string, number>;
    };
  };

  beforeAll(async () => {
    process.env.NODE_ENV = process.env.NODE_ENV || 'test';
    process.env.ADMIN_API_KEY = process.env.ADMIN_API_KEY || 'test-admin-password';
    process.env.AUTH_SESSION_SECRET = process.env.AUTH_SESSION_SECRET || 'test-auth-secret';
    app = await getApp();
    db = (await import('./db/prisma')).prisma;

    const login = await request(app).post('/api/auth/login').send({ password: process.env.ADMIN_API_KEY });
    expect(login.status).toBe(200);
    cookie = ((login.headers['set-cookie'] as unknown as string[]) ?? []).find((c) => c.startsWith('slw_session=')) ?? '';

    const customer = await http().post('/api/customers', { name: `TDS Register ${Date.now()}`, shortCode: 'TDSR', type: 'Monthly' });
    expect(customer.status).toBe(201);
    customerId = rowOf(customer).id;
  }, 30_000);

  afterAll(async () => {
    await db.job.deleteMany({ where: { customerId } });
    await db.customer.deleteMany({ where: { id: customerId } });
    await db.tdsRemittance.deleteMany({ where: { challanNumber: 'TDSREG-TEST' } });
    await db.agentProfile.deleteMany({ where: { name: { startsWith: 'TDSREG ' } } });
  });

  describe('agent master', () => {
    it('stores an upper-cased PAN, derives the deductee type and rejects a malformed PAN', async () => {
      const bad = await http().post('/api/agent-profiles', { name: 'TDSREG Bad', pan: 'ABCDE12345' });
      expect(bad.status).toBe(400);

      const created = await http().post('/api/agent-profiles', { name: 'TDSREG Person', pan: 'abcpe1234f', tdsSection: '194c' });
      expect(created.status).toBe(201);
      expect(bodyOf(created)).toMatchObject({ pan: 'ABCPE1234F', deducteeType: 'individual', tdsSection: '194C' });

      const company = await http().post('/api/agent-profiles', { name: 'TDSREG Firm Co', pan: 'ABCCE1234F' });
      expect(bodyOf(company).deducteeType).toBe('company');
    });

    it('refuses a second agent whose name differs only by case', async () => {
      const dup = await http().post('/api/agent-profiles', { name: 'tdsreg person' });
      expect(dup.status).toBe(409);
    });

    it('re-derives the deductee type when the PAN changes, and can be deleted', async () => {
      const created = await http().post('/api/agent-profiles', { name: 'TDSREG Changer', pan: 'ABCPE1234F' });
      const id = rowOf(created).id;
      const updated = await http().put(`/api/agent-profiles/${id}`, { pan: 'ABCFE1234F' });
      expect(bodyOf(updated).deducteeType).toBe('firm');
      expect((await http().del(`/api/agent-profiles/${id}`)).status).toBe(204);
      expect((await http().del(`/api/agent-profiles/${id}`)).status).toBe(404);
    });
  });

  describe('register', () => {
    it('rejects a missing or inverted date range', async () => {
      expect((await http().get('/api/tds-remittances/register')).status).toBe(400);
      expect((await http().get('/api/tds-remittances/register?from=2032-02-01&to=2032-01-01')).status).toBe(400);
    });

    it('joins deductions to the agent master and flags what is missing', async () => {
      expect((await http().post('/api/jobs', agentJob('TDSREG Person', '2032-01-10'))).status).toBe(201);
      expect((await http().post('/api/jobs', agentJob('  tdsreg PERSON ', '2032-02-10'))).status).toBe(201);
      expect((await http().post('/api/jobs', agentJob('TDSREG Stranger', '2032-02-11'))).status).toBe(201);
      // Outside the range, and agent work without TDS: neither belongs in the register.
      expect((await http().post('/api/jobs', agentJob('TDSREG Person', '2032-05-10'))).status).toBe(201);
      expect((await http().post('/api/jobs', agentJob('TDSREG Person', '2032-02-12', { agentTdsAmount: 0 }))).status).toBe(201);

      const result = await register('2032-01-01', '2032-03-31');
      expect(result.rows).toHaveLength(3);

      const known = result.rows.filter((row) => row.pan === 'ABCPE1234F');
      expect(known).toHaveLength(2);
      expect(known[0]).toMatchObject({ tdsSection: '194C', amountCredited: 9000, tdsDeducted: 90, ratePercent: 1, warnings: [] });

      const stranger = result.rows.find((row) => row.agentName === 'TDSREG Stranger');
      expect(stranger?.warnings).toEqual(['NO_PROFILE', 'NO_PAN', 'BELOW_NO_PAN_RATE', 'NO_SECTION']);

      expect(result.summary).toMatchObject({ rowCount: 3, totalTds: 270, totalCredited: 27000, rowsMissingPan: 1, rowsMissingSection: 1 });
    });

    it('attributes a deposit to the return its deductions belong to, not the month it was paid', async () => {
      // March deductions deposited in April belong in the January-March return.
      const deposit = await http().post('/api/tds-remittances', {
        amount: 100, date: '2032-04-07', periodFrom: '2032-03-01', periodTo: '2032-03-31', challanNumber: 'TDSREG-TEST',
        bsrCode: '0510308', challanSerialNo: '00123',
      });
      expect(deposit.status).toBe(201);

      const q1 = await register('2032-01-01', '2032-03-31');
      expect(q1.remittances).toHaveLength(1);
      expect(q1.summary).toMatchObject({ totalTds: 270, totalDeposited: 100, undeposited: 170 });

      const q2 = await register('2032-04-01', '2032-06-30');
      expect(q2.remittances).toHaveLength(0);
    });
  });
});
