import { startMysql, expectMatchesOpenApi, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createVenueStatusService, type Actor } from '../src/application/venue-status.service.js';
import { seedVenue } from '../src/infrastructure/seed.js';
import { startIdentity, testApp, STAFF_ID, VENUE_ID, type Identity } from './helpers.js';

const actor: Actor = { venueId: VENUE_ID, staffId: STAFF_ID, name: 'Encargado', requestId: 'r1' };
const monday = (hhmm: string): Date => new Date(`2026-11-09T${hhmm}:00+01:00`);

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  await seedVenue(db.pool, VENUE_ID);
  identity = await startIdentity();
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  await db.pool.query('DELETE FROM order_pauses');
  await db.pool.query('DELETE FROM special_closures');
});

const service = (at: Date) => createVenueStatusService({ pool: db.pool, now: () => at });

describe('the public status of the venue', () => {
  it('says when the bar opens today while it is closed in the morning', async () => {
    const body = await service(monday('09:00')).publicStatus(VENUE_ID);
    expect(body).toEqual({
      accepting_orders: true,
      paused_until: null,
      open_now: false,
      closes_at: null,
      opens_at: '2026-11-09T12:00:00+01:00',
      demo_mode: true,
      closed_reason: null,
      online_payment_enabled: false,
    });
  });

  it('has no next opening today once the last shift has started or ended', async () => {
    expect((await service(monday('13:00')).publicStatus(VENUE_ID)).opens_at).toBeNull();
    expect((await service(monday('13:00')).publicStatus(VENUE_ID)).closes_at).toBe('2026-11-10T00:00:00+01:00');
  });

  it('stops taking orders while paused and says until when, with no staff name', async () => {
    await service(monday('13:00')).pause(actor, { duration: '30m', reason: 'Cocina llena' });
    const body = await service(monday('13:10')).publicStatus(VENUE_ID);
    expect(body.accepting_orders).toBe(false);
    expect(body.paused_until).toBe('2026-11-09T12:30:00.000Z');
    expect(JSON.stringify(body)).not.toContain('Encargado');
    expect(JSON.stringify(body)).not.toContain('Cocina llena');
  });

  it('has no end for a pause until the end of the day', async () => {
    await service(monday('13:00')).pause(actor, { duration: 'rest_of_day', reason: null });
    const body = await service(monday('13:10')).publicStatus(VENUE_ID);
    expect(body).toMatchObject({ accepting_orders: false, paused_until: null });
  });

  it('says closed_today for a special closure and has no opening', async () => {
    await db.pool.query(
      "INSERT INTO special_closures (id, venue_id, date, closed_all_day, note, created_by) VALUES (UUID(), ?, '2026-11-09', 1, 'Fiesta', ?)",
      [VENUE_ID, STAFF_ID],
    );
    const body = await service(monday('09:00')).publicStatus(VENUE_ID);
    expect(body).toMatchObject({ open_now: false, opens_at: null, closed_reason: 'closed_today' });
  });
});

describe('online payment in the public status', () => {
  it('says the checkout offers paying online once the owner turns it on', async () => {
    await db.pool.query('UPDATE venue_settings SET online_payment_enabled = 1 WHERE venue_id = ?', [VENUE_ID]);
    try {
      expect((await service(monday('13:00')).publicStatus(VENUE_ID)).online_payment_enabled).toBe(true);
    } finally {
      await db.pool.query('UPDATE venue_settings SET online_payment_enabled = 0 WHERE venue_id = ?', [VENUE_ID]);
    }
  });

  it('says no online payment for a venue with no settings row', async () => {
    const other = '99999999-9999-4999-8999-999999999999';
    expect((await service(monday('13:00')).publicStatus(other)).online_payment_enabled).toBe(false);
  });
});

describe('GET /api/v1/venue/public-status', () => {
  it('answers anyone without a session and matches the contract', async () => {
    const res = await request(testApp(identity, db.pool)).get('/api/v1/venue/public-status');
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'venue', 'venuePublicStatus');
    expect(Object.keys(res.body).sort()).toEqual([
      'accepting_orders',
      'closed_reason',
      'closes_at',
      'demo_mode',
      'open_now',
      'online_payment_enabled',
      'opens_at',
      'paused_until',
    ]);
    expect(res.headers['cache-control']).toBe('public, max-age=10');
  });
});
