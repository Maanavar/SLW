import { createHash, timingSafeEqual } from 'crypto';
import type { User } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import type { AuthClaims } from './authService';
import { hashPassword, isLegacyPasswordHash, verifyPassword } from './passwordService';

interface LoginLookup {
  user: User | null;
  /** True only when the lookup succeeded and the database holds no active admin at all. */
  noActiveAdmin: boolean;
}

async function findLoginUser(email: string | undefined): Promise<LoginLookup> {
  const normalizedEmail = email?.trim().toLowerCase();
  try {
    let user: User | null;
    if (normalizedEmail) {
      user = await prisma.user.findFirst({
        where: { email: normalizedEmail, role: 'admin', isActive: true },
      });
    } else {
      user =
        (await prisma.user.findFirst({
          where: {
            email: env.authDefaultAdminEmail.trim().toLowerCase(),
            role: 'admin',
            isActive: true,
          },
        })) ??
        (await prisma.user.findFirst({
          where: { role: 'admin', isActive: true },
          orderBy: { id: 'asc' },
        }));
    }

    const noActiveAdmin =
      user === null &&
      (await prisma.user.count({ where: { role: 'admin', isActive: true } })) === 0;
    return { user, noActiveAdmin };
  } catch {
    // Database unavailable: only an explicit AUTH_ALLOW_LEGACY_API_KEY_LOGIN may let the key in.
    return { user: null, noActiveAdmin: false };
  }
}

function matchesAdminApiKey(password: string): boolean {
  if (!env.adminApiKey) {
    return false;
  }
  const given = createHash('sha256').update(password).digest();
  const expected = createHash('sha256').update(env.adminApiKey).digest();
  return timingSafeEqual(given, expected);
}

// The login form's display name labels who is at the counter. It is kept as a separate claim
// so the audit trail's actor is always the account that authenticated.
function normalizeOperator(raw: string | undefined, actualName: string): string | null {
  const label = raw?.trim();
  if (!label || label.toLowerCase() === actualName.trim().toLowerCase()) {
    return null;
  }
  return label;
}

export async function authenticateLogin(input: {
  email?: string;
  password: string;
  name?: string;
}): Promise<AuthClaims | null> {
  const { user, noActiveAdmin } = await findLoginUser(input.email);

  if (user) {
    const storedHash = user.passwordHash ?? '';
    let passwordValid = storedHash ? await verifyPassword(storedHash, input.password) : false;

    // One-time upgrade for accounts created before password hashes existed: their only
    // credential was ADMIN_API_KEY. Not gated by the legacy flag, or those accounts would be
    // locked out; it ends as soon as the first login stores a real hash.
    if (!passwordValid && isLegacyPasswordHash(storedHash) && matchesAdminApiKey(input.password)) {
      passwordValid = true;
      await prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await hashPassword(input.password) },
      });
    }

    if (passwordValid) {
      return {
        sub: user.id,
        name: user.name,
        role: 'admin',
        operator: normalizeOperator(input.name, user.name),
        tokenVersion: user.tokenVersion,
      };
    }
  }

  // The key alone identifies nobody. It is accepted when the operator opted in, or to
  // bootstrap a database that has no admin account yet.
  if ((env.allowLegacyApiKeyLogin || noActiveAdmin) && matchesAdminApiKey(input.password)) {
    return {
      sub: null,
      name: 'SLW Admin',
      role: 'admin',
      operator: normalizeOperator(input.name, 'SLW Admin'),
    };
  }

  return null;
}
