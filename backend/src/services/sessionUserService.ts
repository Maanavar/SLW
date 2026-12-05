import { prisma } from '../db/prisma';

// requireAuth runs on every request; a short cache keeps that to about one query a minute
// per user while still ending a deactivated user's session within the TTL.
const CACHE_TTL_MS = 60_000;

export interface SessionUser {
  id: number;
  name: string;
  isActive: boolean;
  tokenVersion: number;
}

const cache = new Map<number, { user: SessionUser | null; expiresAt: number }>();

export async function getSessionUser(userId: number): Promise<SessionUser | null> {
  const hit = cache.get(userId);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.user;
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, isActive: true, tokenVersion: true },
  });
  cache.set(userId, { user, expiresAt: Date.now() + CACHE_TTL_MS });
  return user;
}

export function invalidateSessionUser(userId: number) {
  cache.delete(userId);
}

export async function revokeAllSessions(userId: number): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: { tokenVersion: { increment: 1 } },
  });
  invalidateSessionUser(userId);
}
