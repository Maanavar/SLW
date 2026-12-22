import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bodyOf } from './testHelpers';

const JPEG_BASE64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]).toString('base64');
const CARD_ID = 'VIT-RMP-1';

describe('RMP job cards', () => {
  let client: ReturnType<typeof request.agent>;
  let customerId = 0;
  let otherCustomerId = 0;
  const jobIds: number[] = [];

  const line = (overrides: Record<string, unknown> = {}) => ({
    customerId,
    workTypeName: 'Drum Skimming',
    quantity: 1,
    amount: 500,
    date: '2026-05-05',
    jobCardId: CARD_ID,
    billNo: 'VIT-9001',
    dcNo: 'VIT-1101',
    dcDate: '2026-05-05',
    vehicleNo: 'TN39CD2866',
    rmpHandler: 'Raja',
    ...overrides,
  });

  beforeAll(async () => {
    process.env.ADMIN_API_KEY = process.env.ADMIN_API_KEY || 'test-admin-password';
    process.env.AUTH_SESSION_SECRET = process.env.AUTH_SESSION_SECRET || 'test-auth-secret';
    const { createApp } = await import('./app');
    client = request.agent(createApp());
    const login = await client.post('/api/auth/login').send({ password: process.env.ADMIN_API_KEY });
    expect(login.status).toBe(200);

    const rmp = await client
      .post('/api/customers')
      .send({ name: '__vitest Ramani Motors__', shortCode: 'VITRMP', type: 'Monthly' });
    expect(rmp.status).toBe(201);
    customerId = bodyOf(rmp).id as number;
    const other = await client
      .post('/api/customers')
      .send({ name: '__vitest_other__', shortCode: 'VITOTH', type: 'Monthly' });
    otherCustomerId = bodyOf(other).id as number;
  }, 30_000);

  afterAll(async () => {
    for (const id of jobIds) await client.delete(`/api/jobs/${id}`);
    await client.delete(`/api/customers/${customerId}`);
    await client.delete(`/api/customers/${otherCustomerId}`);
  });

  it('refuses a card without a handler, singly and in bulk', async () => {
    const single = await client.post('/api/jobs').send(line({ rmpHandler: null }));
    expect(single.status).toBe(400);
    const bulk = await client.post('/api/jobs/bulk').send({ jobs: [line({ rmpHandler: undefined })] });
    expect(bulk.status).toBe(400);
  });

  it('does not ask other customers for a handler', async () => {
    const res = await client.post('/api/jobs').send({
      customerId: otherCustomerId,
      workTypeName: 'Turning',
      quantity: 1,
      amount: 100,
      date: '2026-05-05',
    });
    expect(res.status).toBe(201);
    jobIds.push(bodyOf(res).id as number);
  });

  it('adds and replaces the DC photo on a card that is already saved', async () => {
    const created = await client.post('/api/jobs').send(line());
    expect(created.status).toBe(201);
    jobIds.push(bodyOf(created).id as number);

    const none = await client.get(`/api/job-card-photos/${CARD_ID}`);
    expect(bodyOf(none).photo).toBeNull();

    const photo = { mediaType: 'image/jpeg', dataBase64: JPEG_BASE64 };
    expect((await client.put(`/api/job-card-photos/${CARD_ID}`).send(photo)).status).toBe(200);
    expect((await client.put(`/api/job-card-photos/${CARD_ID}`).send(photo)).status).toBe(200);

    const saved = await client.get(`/api/job-card-photos/${CARD_ID}`);
    expect((bodyOf(saved).photo as { dataBase64: string }).dataBase64).toBe(JPEG_BASE64);
  });

  it('clears DC details when an edit sends null', async () => {
    const jobId = jobIds[jobIds.length - 1];
    const res = await client
      .put(`/api/jobs/${jobId}`)
      .send({ dcNo: null, dcDate: null, vehicleNo: null, dcApproval: true });
    expect(res.status).toBe(200);
    expect(bodyOf(res)).toMatchObject({ dcNo: null, dcDate: null, vehicleNo: null, dcApproval: true });
  });
});
