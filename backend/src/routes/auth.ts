import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../config/env';
import { asyncHandler } from '../middleware/asyncHandler';
import { HttpError } from '../middleware/httpError';
import { createAuthToken } from '../services/authService';
import { authenticateLogin } from '../services/authLoginService';
import { revokeAllSessions } from '../services/sessionUserService';
import { getAuthUser, requireAuth } from '../middleware/auth';

const loginSchema = z.object({
  password: z.string().min(1),
  name: z.string().trim().min(2).max(80).optional(),
  email: z.string().trim().email().max(160).optional(),
});

const router = Router();

const SESSION_COOKIE = 'slw_session';
const loginRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Try again in 15 minutes.' },
});

function getSessionCookieOptions(expiresAt: string) {
  return {
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: env.nodeEnv === 'production',
    expires: new Date(expiresAt),
    path: '/',
  };
}

router.post(
  '/login',
  loginRateLimit,
  asyncHandler(async (req, res) => {
    const payload = loginSchema.parse(req.body);
    const claims = await authenticateLogin(payload);

    if (!claims) {
      throw new HttpError(401, 'Invalid credentials');
    }

    const session = await createAuthToken(claims);

    res.cookie(SESSION_COOKIE, session.token, getSessionCookieOptions(session.expiresAt));

    res.json({
      expiresAt: session.expiresAt,
      user: {
        id: claims.sub,
        sub: claims.sub,
        name: claims.name,
        role: claims.role,
        operator: claims.operator ?? null,
      },
    });
  })
);

router.get(
  '/session',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUser = getAuthUser(req);
    if (!authUser) {
      throw new HttpError(401, 'Authentication required');
    }

    res.json({
      user: {
        id: authUser.id,
        name: authUser.name,
        role: authUser.role,
        operator: authUser.operator ?? null,
      },
    });
  })
);

router.post(
  '/logout',
  asyncHandler(async (_req, res) => {
    res.clearCookie(SESSION_COOKIE, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: env.nodeEnv === 'production',
    });
    res.status(204).send();
  })
);

router.post(
  '/logout-all',
  requireAuth,
  asyncHandler(async (req, res) => {
    const authUser = getAuthUser(req);
    if (!authUser) {
      throw new HttpError(401, 'Authentication required');
    }
    // Shared-key sessions have no account row to bump; they end only with their own expiry.
    if (authUser.id !== null) {
      await revokeAllSessions(authUser.id);
    }
    res.clearCookie(SESSION_COOKIE, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: env.nodeEnv === 'production',
    });
    res.status(204).send();
  })
);

export { router as authRouter };
