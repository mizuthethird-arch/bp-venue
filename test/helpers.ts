import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAuth, createLogger, type Broker, type DbPool } from '@barpraza/service-kit';
import { BAR_PRAZA_VENUE_ID } from '@barpraza/testing';
import type { Express } from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { buildApp } from '../src/app.js';
import { createDemoCodesService } from '../src/application/demo-codes.service.js';
import type { GoogleListingService } from '../src/application/google-listing.service.js';
import { createInfoService } from '../src/application/info.service.js';
import { createTablesService } from '../src/application/tables.service.js';
import { createRulesService } from '../src/application/rules.service.js';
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
  const confirm = (claims: Record<string, unknown> = {}, expires = '2m') =>
    new SignJWT({ stf: STAFF_ID, ...claims })
      .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
      .setIssuer(ISSUER)
      .setAudience('pin-confirmation')
      .setExpirationTime(expires)
      .sign(privateKey);
  return {
    url,
    confirm,
    proof: await confirm(),
    auth: createAuth({
      jwksUrl: url,
      issuer: ISSUER,
      staffCookie: '__Host-bp_s_at',
      denylist: { has: (sessionId) => Promise.resolve(sessionId === 'revoked') },
    }),
    sign: (permissions: string[], extra: Record<string, unknown> = { stf: STAFF_ID, name: 'Encargado Test' }) =>
      new SignJWT({ venue_id: VENUE_ID, role: 'owner', permissions, ...extra })
        .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience('staff')
        .setSubject('user-1')
        .setExpirationTime('10m')
        .sign(privateKey),
    service: (scope: string) =>
      new SignJWT({ scope })
        .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience('service')
        .setSubject('ordering')
        .setExpirationTime('5m')
        .sign(privateKey),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type Identity = Awaited<ReturnType<typeof startIdentity>>;

const noListing: GoogleListingService = {
  state: () => Promise.resolve({ status: 'disabled', last_synced_at: null, last_error: null }),
  sync: () => Promise.resolve(null),
  syncIfChanged: () => Promise.resolve(),
};

/** The info, tables, demo code and Google listing dependencies of the app. */
export function infoDeps(pool: DbPool) {
  return {
    info: createInfoService({ pool }),
    tables: createTablesService({ pool }),
    demoCodes: createDemoCodesService({ pool }),
    googleListing: noListing,
    venueId: VENUE_ID,
  };
}

/** The app under test, wired like main.ts. */
export function testApp(
  identity: Identity,
  pool: DbPool,
  service?: VenueStatusService,
  googleListing: GoogleListingService = noListing,
): Express {
  return buildApp({
    serviceName: 'bp-venue',
    pool,
    logger: createLogger('silent'),
    broker,
    service: service ?? createVenueStatusService({ pool }),
    hours: createHoursService({ pool }),
    settings: createSettingsService({ pool }),
    ...infoDeps(pool),
    googleListing,
    auth: identity.auth,
    rules: createRulesService({ pool }),
    staffCookie: '__Host-bp_s_at',
    csrfCookie: '__Host-bp_csrf',
    csrfAllowedOrigins: [ORIGIN],
    jwksUrl: identity.url,
    jwtIssuer: ISSUER,
  });
}
