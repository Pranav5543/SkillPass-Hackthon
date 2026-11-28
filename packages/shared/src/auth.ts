import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';

export type Role = 'CENTRE' | 'DISTRICT_OFFICER' | 'QUALITY' | 'STATE' | 'CANDIDATE';
export interface Principal { sub: string; role: Role; centreId?: string; districtId?: string; name?: string; phone?: string }

const secret = () => process.env.JWT_SECRET ?? 'dev-only-secret-change-me';

export function signToken(p: Principal, expiresIn: string | number = '8h') {
  return jwt.sign(p, secret(), { expiresIn: expiresIn as any, issuer: 'skillpass' });
}

export function requireAuth(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const h = req.header('authorization') ?? '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : '';
    try {
      const p = jwt.verify(token, secret(), { issuer: 'skillpass' }) as Principal;
      if (roles.length && !roles.includes(p.role)) return res.status(403).json({ error: 'forbidden', message: `role ${p.role} cannot do this` });
      (req as any).principal = p;
      next();
    } catch {
      res.status(401).json({ error: 'unauthorized' });
    }
  };
}

export const principal = (req: Request): Principal => (req as any).principal;

/** Operator endpoints: a service token (scripts, other services) OR a logged-in user with one of these roles. */
export function requireInternalOr(...roles: Role[]) {
  const asUser = requireAuth(...roles);
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.header('x-internal-token') === (process.env.INTERNAL_TOKEN ?? 'dev-internal-token')) return next();
    return asUser(req, res, next);
  };
}

/** Service-to-service calls (e.g. rebuild reading the event log). */
export function requireInternal(req: Request, res: Response, next: NextFunction) {
  if (req.header('x-internal-token') !== (process.env.INTERNAL_TOKEN ?? 'dev-internal-token')) return res.status(401).json({ error: 'unauthorized' });
  next();
}
