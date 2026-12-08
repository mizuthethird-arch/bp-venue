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
import { CSRF, ORIGIN, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const SETTINGS = '/api/v1/venue/settings';
const RULES = '/api/v1/venue/order-rules';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let owner: string;
let floor: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  owner = await identity.sign(['settings.manage', 'hours.manage', 'orders.pause']);
  floor = await identity.sign([]);
});

beforeEach(async () => {
  for (const table of ['order_pauses', 'venue_settings', 'outbox']) await db.pool.query(`DELETE FROM ${table}`);
  await seedVenue(db.pool, VENUE_ID);
});

afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

function call(method: 'get' | 'patch' | 'post', path: string, access: string) {
  const agent = request(testApp(identity, db.pool));
  return agent[method](path)
    .set('Origin', ORIGIN)
    .set('X-CSRF-Token', CSRF)
    .set('X-Pin-Confirmation', identity.proof)
    .set('Cookie', `__Host-bp_s_at=${access}; __Host-bp_csrf=${CSRF}`);
}

interface Envelope {
  data: Record<string, unknown>;
}

async function events(type: string): Promise<Envelope[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT payload FROM outbox WHERE type = ?', [type]);
  return rows.map((row) => row['payload'] as Envelope);
}

describe('GET /api/v1/venue/settings', () => {
  it('gives any staff member the rules and toggles', async () => {
    const res = await call('get', SETTINGS, floor);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'venue', 'getVenueSettings');
    expect(res.body).toEqual({
      min_prep_minutes: 20,
      last_order_before_close_min: 30,
      slot_minutes: 15,
      max_orders_per_slot: 4,
      demo_mode: true,
      accepting_orders: true,
      pay_at_pickup_enabled: true,
      online_payment_enabled: false,
      console_sound: true,
      auto_soldout_at_zero: true,
    });
  });

  it('answers 404 for a venue without settings, on reading and on writing', async () => {
    await db.pool.query('DELETE FROM venue_settings');
    expect((await call('get', SETTINGS, floor)).status).toBe(404);
    expect((await call('patch', SETTINGS, owner).send({ demo_mode: false })).status).toBe(404);
  });
});

describe('PATCH /api/v1/venue/order-rules', () => {
  it('saves the rules and audits before and after, without announcing the status', async () => {
    const res = await call('patch', RULES, owner).send({ min_prep_minutes: 35, max_orders_per_slot: 50 });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'venue', 'patchVenueOrderRules');
    expect(res.body).toMatchObject({ min_prep_minutes: 35, max_orders_per_slot: 50, slot_minutes: 15 });
    const [entry] = await events('audit.entry');
    expect(entry?.data['data']).toEqual({
      before: '{"min_prep_minutes":20,"max_orders_per_slot":4}',
      after: '{"min_prep_minutes":35,"max_orders_per_slot":50}',
    });
    expect(await events('venue.status')).toEqual([]);
  });

  it.each([
    {},
    { min_prep_minutes: 4 },
    { min_prep_minutes: 121 },
    { slot_minutes: 61 },
    { max_orders_per_slot: 0 },
    { min_prep_minutes: 20.5 },
    { demo_mode: false },
  ])('answers 422 for %o', async (body) => {
    const res = await call('patch', RULES, owner).send(body);
    expect(res.status).toBe(422);
    expectMatchesOpenApi(res, 'venue', 'patchVenueOrderRules');
  });

  it('needs hours.manage', async () => {
    expect((await call('patch', RULES, floor).send({ slot_minutes: 10 })).status).toBe(403);
  });
});

describe('PATCH /api/v1/venue/settings', () => {
  it('announces venue.status when accepting_orders changes', async () => {
    const res = await call('patch', SETTINGS, owner).send({ accepting_orders: false });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'venue', 'patchVenueSettings');
    const [event] = await events('venue.status');
    expectEventMatches(event, 'venue.status');
    expect(event?.data).toEqual({ venue_id: VENUE_ID, accepting_orders: false, paused_until: null, reason: null });
  });

  it('announces the pause in force when demo_mode changes during one', async () => {
    const paused = await call('post', '/api/v1/venue/pause', owner).send({ duration: '15m', reason: 'Lleno' });
    await db.pool.query('DELETE FROM outbox');
    await call('patch', SETTINGS, owner).send({ demo_mode: false });
    const [event] = await events('venue.status');
    expect(event?.data).toMatchObject({
      accepting_orders: false,
      paused_until: paused.body.pause.until,
      reason: 'Lleno',
    });
  });

  it('announces a pause with no end when demo_mode changes during one', async () => {
    await call('post', '/api/v1/venue/pause', owner).send({ duration: 'rest_of_day' });
    await db.pool.query('DELETE FROM outbox');
    await call('patch', SETTINGS, owner).send({ demo_mode: false });
    expect((await events('venue.status'))[0]?.data).toMatchObject({ accepting_orders: false, paused_until: null });
  });

  it('does not announce the status for other toggles, nor anything when nothing changes', async () => {
    await call('patch', SETTINGS, owner).send({ console_sound: false });
    expect(await events('venue.status')).toEqual([]);
    expect(await events('audit.entry')).toHaveLength(1);
    expect((await call('patch', SETTINGS, owner).send({ console_sound: false })).status).toBe(200);
    expect(await events('audit.entry')).toHaveLength(1);
  });

  it('refuses to turn on online payment with 409 not_available and changes nothing', async () => {
    const res = await call('patch', SETTINGS, owner).send({ online_payment_enabled: true, demo_mode: false });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('not_available');
    expectMatchesOpenApi(res, 'venue', 'patchVenueSettings');
    expect((await call('get', SETTINGS, floor)).body.demo_mode).toBe(true);
    expect((await call('patch', SETTINGS, owner).send({ online_payment_enabled: false })).status).toBe(200);
  });

  it.each([{}, { demo_mode: 'no' }, { min_prep_minutes: 30 }, { 'demo_mode = 1, venue_id': true }])(
    'answers 422 for %o',
    async (body) => {
      expect((await call('patch', SETTINGS, owner).send(body)).status).toBe(422);
    },
  );

  it('needs settings.manage', async () => {
    const hoursOnly = await identity.sign(['hours.manage']);
    expect((await call('patch', SETTINGS, hoursOnly).send({ demo_mode: false })).status).toBe(403);
  });
});
