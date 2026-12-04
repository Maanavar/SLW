import type { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as SessionService from './services/sessionUserService';
import { bodyOf } from './testHelpers';

// Needs a database with the users table. Uses its own accounts and removes them afterwards.
describe('auth hardening', () => {
  const adminKey = process.env.ADMIN_API_KEY || 'test-admin-password';
  const operatorPassword = 'operator-password-1';
  const emails: string[] = [];
  let app: Awaited<ReturnType<typeof getApp>>;
  let db: PrismaClient;
  let sessions: typeof SessionService;

  async function getApp() {
    const { createApp } = await import('./app');
    return createApp();
  }

  function cookieFrom(headers: Record<string, unknown>): string {
    const raw = headers['set-cookie'] as unknown;
    const cookies = Array.isArray(raw) ? (raw as string[]) : [];
    return cookies.find((c) => c.startsWith('slw_session=')) ?? '';
  }

  async function createUser(label: string) {
    const { hashPassword } = await import('./services/passwordService');
    const email = `auth-test-${label}-${Date.now()}@slw.test`;
    emails.push(email);
    return db.user.create({
      data: {
        name: `Real ${label}`,
        email,
        role: 'admin',
        passwordHash: await hashPassword(operatorPassword),
      },
    });
  }

  beforeAll(async () => {
    process.env.NODE_ENV = process.env.NODE_ENV || 'test';
    process.env.ADMIN_API_KEY = adminKey;
    process.env.AUTH_SESSION_SECRET = process.env.AUTH_SESSION_SECRET || 'test-auth-secret';
    app = await getApp();
    db = (await import('./db/prisma')).prisma;
    sessions = await import('./services/sessionUserService');
  }, 30_000);

  afterAll(async () => {
    await db.customer.deleteMany({ where: { shortCode: 'AUTHT' } });
    await db.user.deleteMany({ where: { email: { in: emails } } });
  });

  it('logs the authenticated account, not the name typed at login (S1)', async () => {
    const user = await createUser('spoof');
    const client = request.agent(app);

    const login = await client
      .post('/api/auth/login')
      .send({ email: user.email, password: operatorPassword, name: 'Owner' });
    expect(login.status).toBe(200);
    expect((bodyOf(login).user as { name: string }).name).toBe('Real spoof');
    const cookie = cookieFrom(login.headers);

    const created = await client
      .post('/api/customers')
      .set('Cookie', cookie)
      .send({ name: 'Audit Spoof Check', shortCode: 'AUTHT', type: 'Monthly' });
    expect(created.status).toBe(201);

    const log = await db.activityLog.findFirst({
      where: { entityType: 'CUSTOMER', entityId: String(bodyOf(created).id), action: 'CREATE' },
    });
    expect(log?.actorName).toBe('Real spoof');
    expect(log?.actorUserId).toBe(user.id);
    // The typed label is kept, but as a separate fact.
    expect((log?.metadata as { operator?: string } | null)?.operator).toBe('Owner');
  });

  it('rejects the shared key for an unknown account once real admins exist (S2)', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@slw.test', password: adminKey });
    expect(res.status).toBe(401);
  });

  it('ends the session of a user who is deactivated (S3)', async () => {
    const user = await createUser('inactive');
    const client = request.agent(app);
    const login = await client
      .post('/api/auth/login')
      .send({ email: user.email, password: operatorPassword });
    const cookie = cookieFrom(login.headers);
    expect((await client.get('/api/auth/session').set('Cookie', cookie)).status).toBe(200);

    await db.user.update({ where: { id: user.id }, data: { isActive: false } });
    sessions.invalidateSessionUser(user.id);

    expect((await client.get('/api/auth/session').set('Cookie', cookie)).status).toBe(401);
  });

  it('logout-all invalidates sessions issued earlier (S3)', async () => {
    const user = await createUser('revoke');
    const client = request.agent(app);
    const login = await client
      .post('/api/auth/login')
      .send({ email: user.email, password: operatorPassword });
    const cookie = cookieFrom(login.headers);
    expect((await client.get('/api/auth/session').set('Cookie', cookie)).status).toBe(200);

    expect((await client.post('/api/auth/logout-all').set('Cookie', cookie)).status).toBe(204);

    expect((await client.get('/api/auth/session').set('Cookie', cookie)).status).toBe(401);
  });
});
