import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import argon2 from 'argon2';
import type { RowDataPacket } from 'mysql2';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createLogger } from '../../src/logger.js';
import { createPool, type DbPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { ROLE_IDS } from '../../src/db/seed/reference-data.js';
import { removeFloorUser } from '../helpers/floor-user.js';
import { seedLoginFixtures, clearLoginFixtures, VENUE_ID } from '../helpers/login-fixtures.js';
import { loginCsrf } from '../helpers/login-csrf.js';

// Venue status and pause / resume over HTTP, against a real MySQL.

const env = parseEnv(process.env);
const ORIGIN = 'http://127.0.0.1:5283';
const LOGIN = '/api/v1/staff/auth/login';
const STATUS = '/api/v1/venue/status';
const PAUSE = '/api/v1/venue/pause';
const CSRF = 'venue-csrf';
const PASSWORD = 'Str0ng!Pass#1';
const OWNER = 'encargado@example.com';
const FLOOR = 'venue-floor@example.com';

const logLines: string[] = [];
const logSink = new Writable({
  write: (chunk: Buffer, _enc, cb) => {
    logLines.push(chunk.toString('utf8'));
    cb();
  },
});
const logger = createLogger('info', logSink);

let pool: DbPool;

beforeAll(async () => {
  pool = createPool(env);
  await runMigrations(pool);
  await removeFloorUser(pool, FLOOR);
  await seedLoginFixtures(pool);
  const floorId = randomUUID();
  await pool.query(
    `INSERT INTO identity_users (id, email, password_hash, display_name, kind)
     VALUES (?, ?, ?, 'Venue Floor', 'staff')`,
    [floorId, FLOOR, await argon2.hash(PASSWORD)],
  );
  await pool.query(
    `INSERT INTO identity_staff_members (id, venue_id, user_id, role_id, display_name, is_active)
     VALUES (?, ?, ?, ?, 'Venue Floor', 1)`,
    [randomUUID(), VENUE_ID, floorId, ROLE_IDS.floor],
  );
});

beforeEach(async () => {
  logLines.length = 0;
  await pool.query('DELETE FROM identity_auth_attempts WHERE kind = ?', ['login']);
  await pool.query('DELETE FROM venue_order_pauses WHERE venue_id = ?', [VENUE_ID]);
  await pool.query(
    'UPDATE venue_settings SET accepting_orders = 1, demo_mode = 1 WHERE venue_id = ?',
    [VENUE_ID],
  );
});

afterAll(async () => {
  await pool.query('DELETE FROM venue_order_pauses WHERE venue_id = ?', [VENUE_ID]);
  await removeFloorUser(pool, FLOOR);
  await clearLoginFixtures(pool);
  await pool.end();
});

const makeApp = (): ReturnType<typeof createApp> =>
  createApp({
    env: { ...env, CORS_ORIGINS: [ORIGIN] },
    logger,
    pool,
    mailer: { send: () => Promise.resolve() },
  });

function setCookies(res: { headers: Record<string, unknown> }): string[] {
  const raw = res.headers['set-cookie'];
  if (raw === undefined) return [];
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === 'string');
  return typeof raw === 'string' ? [raw] : [];
}

function cookieValue(lines: string[], name: string): string | undefined {
  const line = lines.find((l) => l.startsWith(`${name}=`));
  if (!line) return undefined;
  return line.slice(name.length + 1).split(';')[0];
}

async function accessFor(email: string): Promise<string> {
  const res = await request(makeApp())
    .post(LOGIN)
    .use(loginCsrf())
    .set('Origin', ORIGIN)
    .send({ email, password: PASSWORD });
  expect(res.status).toBe(200);
  return cookieValue(setCookies(res), 'bp_s_at') ?? '';
}

function status(access?: string): request.Test {
  const req = request(makeApp()).get(STATUS);
  return access === undefined ? req : req.set('Cookie', `bp_s_at=${access}`);
}

function pause(access: string, body: unknown, csrf: string | null = CSRF): request.Test {
  const req = request(makeApp())
    .post(PAUSE)
    .set('Origin', ORIGIN)
    .set('Cookie', csrf === null ? `bp_s_at=${access}` : `bp_s_at=${access}; bp_csrf=${csrf}`);
  if (csrf !== null) req.set('X-CSRF-Token', csrf);
  return req.send(body as object);
}

function resume(access: string, csrf: string | null = CSRF): request.Test {
  const req = request(makeApp())
    .delete(PAUSE)
    .set('Origin', ORIGIN)
    .set('Cookie', csrf === null ? `bp_s_at=${access}` : `bp_s_at=${access}; bp_csrf=${csrf}`);
  if (csrf !== null) req.set('X-CSRF-Token', csrf);
  return req;
}

async function openPauses(): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT COUNT(*) AS total FROM venue_order_pauses WHERE venue_id = ? AND ended_at IS NULL',
    [VENUE_ID],
  );
  return Number(rows[0]?.['total']);
}

describe('GET /api/v1/venue/status', () => {
  it('answers 401 without a session', async () => {
    expect((await status()).status).toBe(401);
  });

  it('answers the status body for any staff member', async () => {
    const res = await status(await accessFor(FLOOR));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      accepting_orders: true,
      paused: false,
      pause: null,
      demo_mode: true,
    });
    expect(typeof (res.body as { open_now: unknown }).open_now).toBe('boolean');
    expect(() => new Date(String((res.body as { closes_at: unknown }).closes_at))).not.toThrow();
  });
});

describe('POST /api/v1/venue/pause', () => {
  it('pauses for 15 minutes, names the person, and writes the pause row', async () => {
    const access = await accessFor(OWNER);
    const before = Date.now();
    const res = await pause(access, { duration: '15m', reason: 'Barra llena' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      paused: true,
      pause: { reason: 'Barra llena', by: 'Encargado Test' },
    });
    const until = Date.parse((res.body as { pause: { until: string } }).pause.until);
    expect(until).toBeGreaterThanOrEqual(before + 15 * 60 * 1000 - 2000);
    expect(until).toBeLessThanOrEqual(Date.now() + 15 * 60 * 1000 + 2000);
    expect(await openPauses()).toBe(1);
  });

  it('gives a null until for rest_of_day', async () => {
    const res = await pause(await accessFor(OWNER), { duration: 'rest_of_day' });
    expect(res.status).toBe(200);
    expect((res.body as { pause: { until: unknown } }).pause.until).toBeNull();
  });

  it('keeps one open pause when pressed twice', async () => {
    const access = await accessFor(OWNER);
    expect((await pause(access, { duration: '15m' })).status).toBe(200);
    expect((await pause(access, { duration: '30m' })).status).toBe(200);
    expect(await openPauses()).toBe(1);
  });

  it('refuses a person without orders.pause with 403', async () => {
    const res = await pause(await accessFor(FLOOR), { duration: '15m' });
    expect(res.status).toBe(403);
    expect(res.body).toHaveProperty('error.code', 'forbidden');
    expect(await openPauses()).toBe(0);
  });

  it('answers 400 for an unknown duration, an over-long reason, or a missing duration', async () => {
    const access = await accessFor(OWNER);
    expect((await pause(access, { duration: '5m' })).status).toBe(400);
    expect((await pause(access, { reason: 'x' })).status).toBe(400);
    expect((await pause(access, { duration: '15m', reason: 'x'.repeat(201) })).status).toBe(400);
  });

  it('stores a hostile reason as plain text, returned as data and never executed', async () => {
    const reason = '<img src=x onerror=alert(1)>';
    const res = await pause(await accessFor(OWNER), { duration: '15m', reason });
    expect(res.status).toBe(200);
    expect((res.body as { pause: { reason: string } }).pause.reason).toBe(reason);
  });

  it('answers 403 csrf without the CSRF header', async () => {
    const res = await pause(await accessFor(OWNER), { duration: '15m' }, null);
    expect(res.status).toBe(403);
    expect(res.body).toHaveProperty('error.code', 'csrf');
  });

  it('answers 401 without a session', async () => {
    const res = await request(makeApp())
      .post(PAUSE)
      .set('Origin', ORIGIN)
      .set('Cookie', `bp_csrf=${CSRF}`)
      .set('X-CSRF-Token', CSRF)
      .send({ duration: '15m' });
    expect(res.status).toBe(401);
  });

  it('writes a venue.pause audit event with no reason text in it', async () => {
    await pause(await accessFor(OWNER), { duration: '15m', reason: 'Secreto' });
    const logs = logLines.join('');
    expect(logs).toContain('"event":"venue.pause"');
    expect(logs).not.toContain('Secreto');
  });

  it('a pause that has passed its end is no longer in force', async () => {
    await pool.query(
      `INSERT INTO venue_order_pauses (id, venue_id, paused_at, resume_at, reason, paused_by)
       VALUES (?, ?, ?, ?, NULL, (SELECT sm.id FROM identity_staff_members sm JOIN identity_users u ON u.id = sm.user_id WHERE u.email = ?))`,
      [randomUUID(), VENUE_ID, new Date(Date.now() - 60_000), new Date(Date.now() - 1000), OWNER],
    );
    const res = await status(await accessFor(FLOOR));
    expect((res.body as { paused: boolean }).paused).toBe(false);
  });
});

describe('DELETE /api/v1/venue/pause', () => {
  it('resumes: paused false, pause null, no open row', async () => {
    const access = await accessFor(OWNER);
    await pause(access, { duration: '30m' });
    const res = await resume(access);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ paused: false, pause: null });
    expect(await openPauses()).toBe(0);
  });

  it('refuses a person without orders.pause with 403', async () => {
    const access = await accessFor(OWNER);
    await pause(access, { duration: '30m' });
    expect((await resume(await accessFor(FLOOR))).status).toBe(403);
    expect(await openPauses()).toBe(1);
  });

  it('answers 403 csrf without the CSRF header', async () => {
    const res = await resume(await accessFor(OWNER), null);
    expect(res.status).toBe(403);
  });
});
