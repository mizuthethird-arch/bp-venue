import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRulesService } from '../src/application/rules.service.js';
import { seedVenue } from '../src/infrastructure/seed.js';
import { CSRF, ORIGIN, startIdentity, STAFF_ID, testApp, VENUE_ID, type Identity } from './helpers.js';

const RULES = '/internal/venue/rules';
const NOW = new Date('2026-11-20T12:00:00Z');

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
});

beforeEach(async () => {
  for (const table of ['order_pauses', 'special_closures', 'opening_hours', 'venue_settings', 'outbox']) {
    await db.pool.query(`DELETE FROM ${table}`);
  }
  await seedVenue(db.pool, VENUE_ID);
});

afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

const rules = () => createRulesService({ pool: db.pool, now: () => NOW }).rules(VENUE_ID);
const get = (token?: string) => {
  const call = request(testApp(identity, db.pool)).get(RULES);
  return token === undefined ? call : call.set('Authorization', `Bearer ${token}`);
};

describe('GET /internal/venue/rules', () => {
  it('gives a service with venue.rules the rules, the week and the closures from yesterday on', async () => {
    await db.pool.query(
      `INSERT INTO special_closures (id, venue_id, date, closed_all_day, opens_at, closes_at, note, created_by)
       VALUES (UUID(), ?, '2026-11-18', 1, NULL, NULL, NULL, ?), (UUID(), ?, '2026-11-19', 1, NULL, NULL, NULL, ?),
              (UUID(), ?, '2026-12-24', 0, '12:00', '18:00', 'Nochebuena', ?)`,
      [VENUE_ID, STAFF_ID, VENUE_ID, STAFF_ID, VENUE_ID, STAFF_ID],
    );
    await db.pool.query(
      `UPDATE opening_hours SET is_open = 1, opens_at = '12:00', closes_at = '16:00',
         second_opens_at = '20:00', second_closes_at = '01:00' WHERE weekday = 5`,
    );
    await db.pool.query('UPDATE opening_hours SET is_open = 0 WHERE weekday = 1');

    const body = await rules();

    expect(body).toMatchObject({
      read_at: NOW.toISOString(),
      accepting_orders: true,
      paused: false,
      paused_until: null,
      min_prep_minutes: 20,
      last_order_before_close_min: 30,
      slot_minutes: 15,
      max_orders_per_slot: 4,
      closures: [
        { date: '2026-11-19', shifts: [] },
        { date: '2026-12-24', shifts: [{ opens_at: '12:00', closes_at: '18:00' }] },
      ],
    });
    expect(body?.week.find((day) => day.weekday === 5)?.shifts).toEqual([
      { opens_at: '12:00', closes_at: '16:00' },
      { opens_at: '20:00', closes_at: '01:00' },
    ]);
    expect(body?.week.find((day) => day.weekday === 1)?.shifts).toEqual([]);
  });

  it.each([
    ['2026-11-20T12:15:00Z', true, '2026-11-20T12:15:00.000Z'],
    [null, true, null],
    ['2026-11-20T11:00:00Z', false, null],
  ])('reports a pause that resumes at %s as paused=%s', async (resumeAt, paused, until) => {
    await db.pool.query(
      `INSERT INTO order_pauses (id, venue_id, resume_at, paused_by, paused_by_name) VALUES (UUID(), ?, ?, ?, 'Ana')`,
      [VENUE_ID, resumeAt === null ? null : new Date(resumeAt), STAFF_ID],
    );
    expect(await rules()).toMatchObject({ paused, paused_until: until });
  });

  it('answers null for a venue without settings', async () => {
    await db.pool.query('DELETE FROM venue_settings');
    expect(await rules()).toBeNull();
  });

  it('serves the contract body to the venue.rules scope only', async () => {
    const res = await get(await identity.service('venue.rules'));
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'venue', 'getInternalVenueRules');
  });

  it('refuses no token, another scope, a staff token and a request with a cookie', async () => {
    expect((await get()).status).toBe(401);
    expect((await get(await identity.service('jobs.run'))).status).toBe(403);
    expect((await get(await identity.sign(['settings.manage']))).status).toBe(401);
    const withCookie = await get(await identity.service('venue.rules')).set('Cookie', 'a=b');
    expect(withCookie.status).toBe(403);
  });

  it('answers 404 when the venue has no settings', async () => {
    await db.pool.query('DELETE FROM venue_settings');
    expect((await get(await identity.service('venue.rules'))).status).toBe(404);
  });
});

describe('PATCH /api/v1/venue/order-rules', () => {
  it('announces venue.hours_changed so ordering reads the new rules', async () => {
    const owner = await identity.sign(['hours.manage']);
    const res = await request(testApp(identity, db.pool))
      .patch('/api/v1/venue/order-rules')
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', CSRF)
      .set('Cookie', `__Host-bp_s_at=${owner}; __Host-bp_csrf=${CSRF}`)
      .send({ max_orders_per_slot: 6 });
    expect(res.status).toBe(200);
    const [rows] = await db.pool.query<RowDataPacket[]>(
      "SELECT payload FROM outbox WHERE type = 'venue.hours_changed'",
    );
    expect(rows).toHaveLength(1);
    expect((rows[0]?.['payload'] as { data: unknown }).data).toMatchObject({ applies_to: 'order_rules' });
  });
});
