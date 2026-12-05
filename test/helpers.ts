import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAuth, createLogger, type Broker, type DbPool } from '@barpraza/service-kit';
import { BAR_PRAZA_VENUE_ID } from '@barpraza/testing';
import type { Express } from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { buildApp } from '../src/app.js';
import { createHoursService } from '../src/application/hours.service.js';
import { createSettingsService } from '../src/application/settings.service.js';
import { createVenueStatusService, type VenueStatusService } from '../src/application/venue-status.service.js';

export const ORIGIN = 'https://bp.localhost';
export const CSRF = 'venue-csrf';
export const STAFF_ID = '22222222-2222-4222-8222-222222222222';
export const VENUE_ID = BAR_PRAZA_VENUE_ID;
const ISSUER = 'https://identity.test';

export const broker = {
  channel: () => Promise.resolve({ close: () => Promise.resolve() }),
} as unknown as Broker;

/** A local JWKS server that signs staff tokens shaped like the ones identity issues. */
export async function startIdentity() {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return {
    auth: createAuth({ jwksUrl: url, issuer: ISSUER, staffCookie: '__Host-bp_s_at' }),
    sign: (permissions: string[], extra: Record<string, unknown> = { stf: STAFF_ID, name: 'Encargado Test' }) =>
      new SignJWT({ venue_id: VENUE_ID, role: 'owner', permissions, ...extra })
        .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience('staff')
        .setSubject('user-1')
        .setExpirationTime('10m')
        .sign(privateKey),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type Identity = Awaited<ReturnType<typeof startIdentity>>;

/** The app under test, wired like main.ts. */
export function testApp(identity: Identity, pool: DbPool, service?: VenueStatusService): Express {
  return buildApp({
    serviceName: 'bp-venue',
    pool,
    logger: createLogger('silent'),
    broker,
    service: service ?? createVenueStatusService({ pool }),
    hours: createHoursService({ pool }),
    settings: createSettingsService({ pool }),
    auth: identity.auth,
    staffCookie: '__Host-bp_s_at',
    csrfCookie: '__Host-bp_csrf',
    csrfAllowedOrigins: [ORIGIN],
  });
}
