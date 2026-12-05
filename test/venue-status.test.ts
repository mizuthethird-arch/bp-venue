import { randomUUID } from 'node:crypto';
import {
  expectEventMatches,
  expectMatchesOpenApi,
  startMysql,
  type MysqlHandle,
  type TestDatabase,
} from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedVenue } from '../src/infrastructure/seed.js';
import { CSRF, ORIGIN, STAFF_ID, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const STATUS = '/api/v1/venue/status';
const PAUSE = '/api/v1/venue/pause';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let owner: string;
let floor: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  await seedVenue(db.pool, VENUE_ID);
  identity = await startIdentity();
  owner = await identity.sign(['orders.pause']);
  floor = await identity.sign([]);
});

beforeEach(async () => {
  await db.pool.query('DELETE FROM order_pauses');
  await db.pool.query('DELETE FROM outbox');
});

afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

const app = () => testApp(identity, db.pool);
const cookies = (access: string) => `__Host-bp_s_at=${access}; __Host-bp_csrf=${CSRF}`;

function status(access: string) {
  return request(app()).get(STATUS).set('Cookie', cookies(access));
}

function pause(access: string, body: object) {
  return request(app())
    .post(PAUSE)
    .set('Origin', ORIGIN)
    .set('X-CSRF-Token', CSRF)
    .set('Cookie', cookies(access))
    .send(body);
}

function resume(access: string) {
  return request(app()).delete(PAUSE).set('Origin', ORIGIN).set('X-CSRF-Token', CSRF).set('Cookie', cookies(access));
}

async function openPauses(): Promise<number> {
  const [rows] = await db.pool.query<RowDataPacket[]>(
    'SELECT COUNT(*) AS total FROM order_pauses WHERE ended_at IS NULL',
  );
  return Number(rows[0]?.['total']);
}

interface Envelope {
  type: string;
  data: Record<string, unknown>;
}

async function events(type: string): Promise<Envelope[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT payload FROM outbox WHERE type = ?', [type]);
  return rows.map((row) => row['payload'] as Envelope);
}

describe('GET /api/v1/venue/status', () => {
  it('answers 401 without a session', async () => {
    expect((await request(app()).get(STATUS)).status).toBe(401);
  });

  it('answers the status body for any staff member, never cached', async () => {
    const res = await status(floor);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ accepting_orders: true, paused: false, pause: null, demo_mode: true });
    expectMatchesOpenApi(res, 'venue', 'venueStatus');
  });
});

describe('POST /api/v1/venue/pause', () => {
  it('pauses for 15 minutes, names the person, and writes the pause row', async () => {
    const before = Date.now();
    const res = await pause(owner, { duration: '15m', reason: 'Barra llena' });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'venue', 'venuePause');
    expect(res.body).toMatchObject({ paused: true, pause: { reason: 'Barra llena', by: 'Encargado Test' } });
    const until = Date.parse(res.body.pause.until);
    expect(until).toBeGreaterThanOrEqual(before + 15 * 60_000 - 2000);
    expect(until).toBeLessThanOrEqual(Date.now() + 15 * 60_000 + 2000);
    expect(await openPauses()).toBe(1);
  });

  it('gives a null until for rest_of_day', async () => {
    const res = await pause(owner, { duration: 'rest_of_day' });
    expect(res.status).toBe(200);
    expect(res.body.pause.until).toBeNull();
  });

  it('keeps one open pause when pressed twice, also at the same time', async () => {
    await pause(owner, { duration: '15m' });
    await pause(owner, { duration: '30m' });
    await Promise.all([pause(owner, { duration: '15m' }), pause(owner, { duration: '15m' })]);
    expect(await openPauses()).toBe(1);
  });

  it('falls back to the user id and an empty name when the token has neither', async () => {
    const res = await pause(await identity.sign(['orders.pause'], {}), { duration: '15m' });
    expect(res.body.pause.by).toBe('');
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT paused_by FROM order_pauses');
    expect(rows[0]?.['paused_by']).toBe('user-1');
  });

  it('refuses a person without orders.pause with 403', async () => {
    const res = await pause(floor, { duration: '15m' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('forbidden');
    expect(await openPauses()).toBe(0);
  });

  it.each([{ duration: '5m' }, { reason: 'x' }, { duration: '15m', reason: 'x'.repeat(201) }])(
    'answers 400 for %o',
    async (body) => {
      const res = await pause(owner, body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_error');
    },
  );

  it('stores a hostile reason as plain text', async () => {
    const reason = "<img src=x onerror=alert(1)>'; DROP TABLE order_pauses; --";
    const res = await pause(owner, { duration: '15m', reason });
    expect(res.body.pause.reason).toBe(reason);
    expect(await openPauses()).toBe(1);
  });

  it.each([
    ['no token header', ORIGIN, ''],
    ['another token', ORIGIN, 'other-csrf'],
    ['a longer token', ORIGIN, `${CSRF}x`],
    ['a foreign origin', 'https://evil.test', CSRF],
  ])('answers 403 csrf with %s', async (_case, origin, token) => {
    const res = await request(app())
      .post(PAUSE)
      .set('Origin', origin)
      .set('X-CSRF-Token', token)
      .set('Cookie', cookies(owner))
      .send({ duration: '15m' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('csrf');
  });

  it('answers 403 csrf without the CSRF cookie and the Origin', async () => {
    const res = await request(app()).post(PAUSE).set('Cookie', `__Host-bp_s_at=${owner}`).send({ duration: '15m' });
    expect(res.status).toBe(403);
  });

  it('answers 401 without a session', async () => {
    const res = await request(app()).post(PAUSE).set('Origin', ORIGIN).send({ duration: '15m' });
    expect(res.status).toBe(401);
  });

  it('puts venue.status in the outbox with the contract envelope', async () => {
    const res = await pause(owner, { duration: '15m', reason: 'Barra llena' });
    const [event] = await events('venue.status');
    expectEventMatches(event, 'venue.status');
    expect(event?.data).toEqual({
      venue_id: VENUE_ID,
      accepting_orders: false,
      paused_until: res.body.pause.until,
      reason: 'Barra llena',
    });
  });

  it('audits venue.pause with the staff member and without the reason', async () => {
    await pause(owner, { duration: '15m', reason: 'Secreto' });
    const [entry] = await events('audit.entry');
    expectEventMatches(entry, 'audit.entry');
    expect(entry?.data).toMatchObject({ action: 'venue.pause', actor_id: STAFF_ID, data: { duration: '15m' } });
    expect(JSON.stringify(entry)).not.toContain('Secreto');
  });

  it('keeps no pause when the event cannot be written, and leaks nothing', async () => {
    await db.pool.query('RENAME TABLE outbox TO outbox_away');
    const res = await pause(owner, { duration: '15m' });
    await db.pool.query('RENAME TABLE outbox_away TO outbox');
    expect(res.status).toBe(500);
    expect(res.text).not.toContain('outbox');
    expect(await openPauses()).toBe(0);
  });

  it('treats a pause past its end as over', async () => {
    await db.pool.query(
      `INSERT INTO order_pauses (id, venue_id, paused_at, resume_at, paused_by, paused_by_name) VALUES (?, ?, ?, ?, ?, 'x')`,
      [randomUUID(), VENUE_ID, new Date(Date.now() - 60_000), new Date(Date.now() - 1000), STAFF_ID],
    );
    expect((await status(floor)).body.paused).toBe(false);
  });
});

describe('DELETE /api/v1/venue/pause', () => {
  it('resumes and announces it', async () => {
    await pause(owner, { duration: '30m' });
    await db.pool.query('DELETE FROM outbox');
    const res = await resume(owner);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'venue', 'venueResume');
    expect(res.body).toMatchObject({ paused: false, pause: null });
    expect(await openPauses()).toBe(0);
    const [event] = await events('venue.status');
    expect(event?.data).toEqual({ venue_id: VENUE_ID, accepting_orders: true, paused_until: null, reason: null });
    expect((await events('audit.entry'))[0]?.data).toMatchObject({ action: 'venue.resume' });
  });

  it('refuses a person without orders.pause with 403', async () => {
    await pause(owner, { duration: '30m' });
    expect((await resume(floor)).status).toBe(403);
    expect(await openPauses()).toBe(1);
  });

  it('answers 403 csrf without the CSRF header', async () => {
    const res = await request(app()).delete(PAUSE).set('Origin', ORIGIN).set('Cookie', cookies(owner));
    expect(res.status).toBe(403);
  });
});
