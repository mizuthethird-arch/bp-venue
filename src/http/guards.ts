import type { createAuth } from '@barpraza/service-kit';
import type { RequestHandler } from 'express';
import { requireCsrf } from './csrf.js';
import { requirePin } from './pin.js';

export interface GuardDeps {
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff'>;
  staffCookie: string;
  csrfCookie: string;
  csrfAllowedOrigins: readonly string[];
  jwksUrl: string;
  jwtIssuer: string;
}

export interface Guards {
  /** A staff session, with the permission when one is named. Answers are never cached. */
  staff(permission?: string): RequestHandler;
  csrf: RequestHandler;
  /** Use after staff() on a change that needs the PIN. */
  pin: RequestHandler;
  staffCookie: string;
}

export function createGuards(deps: GuardDeps): Guards {
  return {
    staff: (permission) => {
      const guard = deps.auth.requireStaff(permission);
      return (req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        return guard(req, res, next);
      };
    },
    csrf: requireCsrf({ allowedOrigins: deps.csrfAllowedOrigins, cookieName: deps.csrfCookie }),
    pin: requirePin(deps),
    staffCookie: deps.staffCookie,
  };
}
