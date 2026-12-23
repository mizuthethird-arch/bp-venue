import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGoogleBusiness } from '../src/adapters/google-business.js';
import { createGoogleListingService } from '../src/application/google-listing.service.js';
import { createHoursService, type ClosureBody, type DayBody } from '../src/application/hours.service.js';
import { businessDate, shiftDate } from '../src/domain/business-clock.js';
import { googleHours } from '../src/domain/google-hours.js';
import { seedVenue } from '../src/infrastructure/seed.js';
import { CSRF, ORIGIN, STAFF_ID, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const PATH = '/api/v1/integrations/google-business';
const START = new Date('2026-12-23T12:00:00.000Z');

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let google: Server;
let url: string;
let status: number;
let now: Date;
let isOn: boolean;
const calls: { method: string | undefined; url: string | undefined; auth: string | undefined; body: unknown }[] = [];

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  google = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
      res.writeHead(status).end('{}');
    });
  });
  await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${String((google.address() as AddressInfo).port)}/v1/locations/dev`;
});
beforeEach(async () => {
  for (const table of ['google_listings', 'special_closures', 'opening_hours']) {
    await db.pool.query(`DELETE FROM ${table}`);
  }
  await seedVenue(db.pool, VENUE_ID);
  calls.length = 0;
  status = 200;
  now = START;
  isOn = true;
});
afterAll(async () => {
  await new Promise<void>((resolve) => google.close(() => resolve()));
  await identity.close();
  await db.drop();
  await mysql.stop();
});

const service = (address = url) =>
  createGoogleListingService({
    pool: db.pool,
    venueId: VENUE_ID,
    hours: createHoursService({ pool: db.pool, now: () => now }),
    listing: createGoogleBusiness({ url: address, token: 'dev' }),
    isEnabled: () => Promise.resolve(isOn),
    now: () => now,
  });

const closeMondays = () => db.pool.query('UPDATE opening_hours SET is_open = 0 WHERE weekday = 1');
const later = (minutes: number) => {
  now = new Date(now.getTime() + minutes * 60_000);
};

describe('googleHours', () => {
  const day = (weekday: number, hours: (string | null)[], isOpen = true): DayBody => ({
    weekday,
    is_open: isOpen,
    opens_at: hours[0] ?? null,
    closes_at: hours[1] ?? null,
    second_opens_at: hours[2] ?? null,
    second_closes_at: hours[3] ?? null,
    past_midnight: false,
  });
  const closure = (date: string, hours: [string, string] | null): ClosureBody => ({
    id: 'c',
    date,
    closed_all_day: hours === null,
    opens_at: hours?.[0] ?? null,
    closes_at: hours?.[1] ?? null,
    note: 'internal',
  });
  const at = (hours: number, minutes = 0) => ({ hours, minutes });

  it('writes both shifts, midnight and a close on the next day', () => {
    const week = [day(1, ['12:00', '16:30', '20:00', '00:00']), day(2, [], false), day(7, ['12:00', '02:00'])];
    expect(googleHours(week, []).regularHours.periods).toEqual([
      { openDay: 'MONDAY', openTime: at(12), closeDay: 'MONDAY', closeTime: at(16, 30) },
      { openDay: 'MONDAY', openTime: at(20), closeDay: 'MONDAY', closeTime: at(24) },
      { openDay: 'SUNDAY', openTime: at(12), closeDay: 'MONDAY', closeTime: at(2) },
    ]);
  });

  it('writes a closed day and special hours, without the internal note', () => {
    const closures = [closure('2026-12-25', null), closure('2026-12-31', ['12:00', '01:00'])];
    expect(googleHours([], closures).specialHours.specialHourPeriods).toEqual([
      { startDate: { year: 2026, month: 12, day: 25 }, closed: true },
      {
        startDate: { year: 2026, month: 12, day: 31 },
        openTime: at(12),
        endDate: { year: 2027, month: 1, day: 1 },
        closeTime: at(1),
      },
    ]);
  });
});

describe('the sync', () => {
  it('sends the hours once and again only after a change', async () => {
    await service().syncIfChanged();
    await service().syncIfChanged();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'PATCH',
      url: '/v1/locations/dev?updateMask=regularHours,specialHours',
      auth: 'Bearer dev',
    });
    await closeMondays();
    expect((await service().state()).status).toBe('pending');
    await service().syncIfChanged();
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[1]?.body)).not.toContain('"openDay":"MONDAY"');
    expect(await service().state()).toEqual({
      status: 'synced',
      last_synced_at: START.toISOString(),
      last_error: null,
    });
  });

  it('sends a new closure', async () => {
    await service().syncIfChanged();
    await db.pool.query(
      `INSERT INTO special_closures (id, venue_id, date, closed_all_day, created_by) VALUES (UUID(), ?, '2026-12-25', 1, ?)`,
      [VENUE_ID, STAFF_ID],
    );
    await service().syncIfChanged();
    expect(calls[1]?.body).toMatchObject({
      specialHours: { specialHourPeriods: [{ startDate: { year: 2026, month: 12, day: 25 }, closed: true }] },
    });
  });

  it('waits longer after each refusal and recovers', async () => {
    status = 429;
    await service().syncIfChanged();
    expect(await service().state()).toEqual({ status: 'pending', last_synced_at: null, last_error: 'google_429' });
    await service().syncIfChanged();
    expect(calls).toHaveLength(1);
    later(1);
    await service().syncIfChanged();
    later(1);
    await service().syncIfChanged();
    expect(calls).toHaveLength(2);
    later(1);
    status = 200;
    await service().syncIfChanged();
    expect(calls).toHaveLength(3);
    expect(await service().state()).toMatchObject({ status: 'synced', last_error: null });
  });

  it('never waits more than an hour', async () => {
    status = 500;
    for (let hour = 0; hour < 12; hour += 1) {
      await service().syncIfChanged();
      later(60);
    }
    expect(calls).toHaveLength(12);
  });

  it('says when Google cannot be reached', async () => {
    await service('http://127.0.0.1:1').syncIfChanged();
    expect((await service().state()).last_error).toBe('google_unreachable');
  });

  it('does nothing while the feature is off', async () => {
    isOn = false;
    await service().syncIfChanged();
    expect(await service().sync()).toBeNull();
    expect(calls).toEqual([]);
    expect((await service().state()).status).toBe('disabled');
  });
});

describe('the routes', () => {
  const call = async (method: 'get' | 'post', path: string, permission = 'integrations.manage') => {
    const agent = request(testApp(identity, db.pool, undefined, service()));
    return agent[method](path)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', CSRF)
      .set('Cookie', `__Host-bp_s_at=${await identity.sign([permission])}; __Host-bp_csrf=${CSRF}`);
  };

  it('answers the state and sends the hours now', async () => {
    const before = await call('get', PATH);
    expectMatchesOpenApi(before, 'venue', 'getIntegrationsGoogleBusiness');
    expect(before.body).toEqual({ status: 'never', last_synced_at: null, last_error: null });
    const after = await call('post', `${PATH}/sync`);
    expect(after.status).toBe(200);
    expectMatchesOpenApi(after, 'venue', 'postIntegrationsGoogleBusinessSync');
    expect(after.body.status).toBe('synced');
    await call('post', `${PATH}/sync`);
    expect(calls).toHaveLength(2);
  });

  it('answers 409 while the feature is off and 403 without the permission', async () => {
    expect((await call('get', PATH, 'hours.manage')).status).toBe(403);
    expect((await call('post', `${PATH}/sync`, 'hours.manage')).status).toBe(403);
    isOn = false;
    const res = await call('post', `${PATH}/sync`);
    expect([res.status, res.body.error.code]).toEqual([409, 'feature_disabled']);
  });

  it('keeps today in the special hours', async () => {
    const today = businessDate(new Date());
    now = new Date();
    await db.pool.query(
      `INSERT INTO special_closures (id, venue_id, date, closed_all_day, created_by) VALUES (UUID(), ?, ?, 1, ?), (UUID(), ?, ?, 1, ?)`,
      [VENUE_ID, today, STAFF_ID, VENUE_ID, shiftDate(today, -1), STAFF_ID],
    );
    await service().sync();
    const { specialHours } = calls[0]?.body as { specialHours: { specialHourPeriods: unknown[] } };
    expect(specialHours.specialHourPeriods).toHaveLength(1);
  });
});
