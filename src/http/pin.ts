import type { RequestHandler } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { actorOf } from './actor.js';
import { refuse } from './body.js';

export interface PinDeps {
  jwksUrl: string;
  jwtIssuer: string;
  staffCookie: string;
}

/** Lets a request through only with identity's proof that this staff member just typed their PIN. */
export function requirePin(deps: PinDeps): RequestHandler {
  const keys = createRemoteJWKSet(new URL(deps.jwksUrl));
  const options = { issuer: deps.jwtIssuer, audience: 'pin-confirmation', algorithms: ['ES256'] };
  return async (req, res, next) => {
    const { staffId } = actorOf(req, res, deps.staffCookie);
    const confirmed = await jwtVerify(req.get('X-Pin-Confirmation') ?? '', keys, options).then(
      ({ payload }) => payload['stf'] === staffId,
      () => false,
    );
    if (confirmed) next();
    else refuse(res, 403, 'pin_required', 'Confirm your PIN to make this change');
  };
}
