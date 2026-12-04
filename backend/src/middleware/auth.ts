import type { NextFunction, Request, Response } from 'express';
import { HttpError } from './httpError';
import { verifyAuthToken } from '../services/authService';
import { getSessionUser } from '../services/sessionUserService';

export interface AuthenticatedUser {
  id: number | null;
  name: string;
  role: 'admin';
  operator?: string | null;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthenticatedUser;
}

export function getAuthUser(req: Request): AuthenticatedUser | null {
  const authReq = req as AuthenticatedRequest;
  return authReq.authUser ?? null;
}

function parseCookieToken(req: Request): string | null {
  return (req.cookies as Record<string, string>)?.slw_session ?? null;
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  void (async () => {
    const token = parseCookieToken(req);
    if (!token) {
      throw new HttpError(401, 'Authentication required');
    }

    const claims = await verifyAuthToken(token);
    if (!claims) {
      throw new HttpError(401, 'Session expired or invalid token');
    }

    let name = claims.name;
    if (claims.sub !== null) {
      // A signed token proves who logged in, not that the account is still allowed in.
      const sessionUser = await getSessionUser(claims.sub);
      if (
        !sessionUser ||
        !sessionUser.isActive ||
        sessionUser.tokenVersion !== (claims.tokenVersion ?? 0)
      ) {
        throw new HttpError(401, 'Session expired or invalid token');
      }
      name = sessionUser.name;
    }

    (req as AuthenticatedRequest).authUser = {
      id: claims.sub,
      name,
      role: claims.role,
      operator: claims.operator ?? null,
    };

    next();
  })().catch(next);
}
