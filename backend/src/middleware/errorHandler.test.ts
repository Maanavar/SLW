import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { errorHandler } from './errorHandler';

function run(code: string) {
  const error = new Prisma.PrismaClientKnownRequestError('boom', { code, clientVersion: 'test' });
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  errorHandler(error, {} as never, res as never, vi.fn());
  return { status: res.status.mock.calls[0]?.[0] as number, body: res.json.mock.calls[0]?.[0] as { code?: string } };
}

describe('errorHandler Prisma mapping', () => {
  it('maps unique violations to 409', () => expect(run('P2002').status).toBe(409));
  it('maps foreign-key violations to 409', () => expect(run('P2003').status).toBe(409));
  it('maps missing records to 404', () => expect(run('P2025').status).toBe(404));
  it('still reports an out-of-date schema as 503', () => expect(run('P2022').status).toBe(503));
});
