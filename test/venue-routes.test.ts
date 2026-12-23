import { createAuth, createLogger, type DbPool } from '@barpraza/service-kit';
import { checkPermissionMatrix, startTestJwks, type TestJwks } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { createHoursService } from '../src/application/hours.service.js';
import { createSettingsService } from '../src/application/settings.service.js';
import type { VenueStatusService } from '../src/application/venue-status.service.js';
import { loadVenueConfig } from '../src/config.js';
import {
  broker,
  CSRF,
  infoDeps,
  ORIGIN,
  STAFF_ID,
  startIdentity,
  testApp,
  VENUE_ID,
  type Identity,
} from './helpers.js';

const BODY = { accepting_orders: true, paused: false, pause: null, open_now: true, closes_at: null, demo_mode: true };
const service = { status: vi.fn(), publicStatus: vi.fn(), pause: vi.fn(), resume: vi.fn() };
const pool = { query: () => Promise.resolve([[{ ok: 1 }], []]) } as unknown as DbPool;

let identity: Identity;
let jwks: TestJwks;
let access: string;

beforeAll(async () => {
  identity = await startIdentity();
  jwks = await startTestJwks();
  access = await identity.sign(['orders.pause']);
});
afterAll(async () => {
  await identity.close();
  await jwks.close();
});
beforeEach(() => {
  vi.clearAllMocks();
  for (const call of [service.status, service.pause, service.resume]) call.mockResolvedValue(BODY);
});

const app = () => testApp(identity, pool, service as VenueStatusService);

describe('venue routes', () => {
  it.each([
    [{ duration: '15m', reason: '' }, null],
    [{ duration: '30m' }, null],
    [{ duration: 'rest_of_day', reason: 'Fiesta' }, 'Fiesta'],
  ])('passes %o to the service', async (body, reason) => {
    await request(app())
      .post('/api/v1/venue/pause')
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', CSRF)
      .set('Cookie', `__Host-bp_s_at=${access}; __Host-bp_csrf=${CSRF}`)
      .send(body);
    expect(service.pause).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: VENUE_ID, staffId: STAFF_ID, name: 'Encargado Test' }),
      { duration: body.duration, reason },
    );
  });

  it('answers 500 without details when the service fails', async () => {
    service.status.mockRejectedValueOnce(new Error('database is down'));
    const res = await request(app()).get('/api/v1/venue/status').set('Cookie', `__Host-bp_s_at=${access}`);
    expect(res.status).toBe(500);
    expect(res.text).not.toContain('database is down');
  });

  it('refuses the token of a revoked session at once with 401 session_expired', async () => {
    const revoked = await identity.sign(['orders.pause'], { sid: 'revoked' });
    const res = await request(app()).get('/api/v1/venue/status').set('Cookie', `__Host-bp_s_at=${revoked}`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('session_expired');
    expect(service.status).not.toHaveBeenCalled();
  });

  it('answers /healthz and /readyz', async () => {
    expect((await request(app()).get('/healthz')).status).toBe(200);
    expect((await request(app()).get('/readyz')).status).toBe(200);
  });

  it('refuses every caller the contract of venue refuses', async () => {
    const guarded = buildApp({
      serviceName: 'bp-venue',
      pool,
      logger: createLogger('silent'),
      broker,
      service: service as VenueStatusService,
      hours: createHoursService({ pool }),
      settings: createSettingsService({ pool }),
      ...infoDeps(pool),
      auth: createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer }),
      staffCookie: 'bp_staff',
      csrfCookie: 'bp_csrf',
      csrfAllowedOrigins: [ORIGIN],
      jwksUrl: `${jwks.url}/jwks`,
      jwtIssuer: jwks.issuer,
    });
    expect(await checkPermissionMatrix(guarded, 'venue', jwks)).toEqual([]);
  });
});

describe('settings', () => {
  const env = {
    SERVICE_NAME: 'bp-venue',
    DB_HOST: 'mysql',
    DB_NAME: 'venue',
    DB_USER: 'venue',
    DB_PASSWORD: 'x',
    RABBITMQ_URL: 'amqp://venue:venue@rabbitmq:5672/bp',
    VENUE_ID: 'v',
    VALKEY_URL: 'redis://valkey:6379',
    JWKS_URL: 'http://identity:3000/.well-known/jwks.json',
    JWT_ISSUER: 'https://identity.barpraza.test',
    CSRF_ALLOWED_ORIGINS: 'https://bp.localhost, https://other.test',
    IDENTITY_URL: 'http://identity:3000',
    OPS_URL: 'http://ops:3000',
    SERVICE_CLIENT_SECRET: 'x',
  };

  it('defaults the cookies to the __Host- names and splits the origins', () => {
    const config = loadVenueConfig(env);
    expect(config.STAFF_COOKIE).toBe('__Host-bp_s_at');
    expect(config.CSRF_COOKIE).toBe('__Host-bp_csrf');
    expect(config.CSRF_ALLOWED_ORIGINS).toEqual(['https://bp.localhost', 'https://other.test']);
  });

  it('refuses to start without the allowed origins', () => {
    expect(() => loadVenueConfig({ ...env, CSRF_ALLOWED_ORIGINS: '' })).toThrow(/CSRF_ALLOWED_ORIGINS/);
  });
});
