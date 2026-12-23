import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { businessDate, shiftDate } from '../src/domain/business-clock.js';
import { seedVenue } from '../src/infrastructure/seed.js';
import { STAFF_ID, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
});
beforeEach(async () => {
  for (const table of ['special_closures', 'opening_hours']) await db.pool.query(`DELETE FROM ${table}`);
  await seedVenue(db.pool, VENUE_ID);
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

const inDays = (days: number) => shiftDate(businessDate(new Date()), days);

const addClosure = (date: string, hours: [string, string] | null = null) =>
  db.pool.query(
    `INSERT INTO special_closures (id, venue_id, date, closed_all_day, opens_at, closes_at, note, created_by)
     VALUES (UUID(), ?, ?, ?, ?, ?, 'Obra en la cocina', ?)`,
    [VENUE_ID, date, hours === null ? 1 : 0, hours?.[0] ?? null, hours?.[1] ?? null, STAFF_ID],
  );

async function read() {
  const res = await request(testApp(identity, db.pool)).get('/api/v1/venue/public-hours');
  expect(res.status).toBe(200);
  expectMatchesOpenApi(res, 'venue', 'venuePublicHours');
  return res;
}

describe('GET /api/v1/venue/public-hours', () => {
  it('gives anyone the seven days and lets the answer be cached', async () => {
    const res = await read();
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.body.closures).toEqual([]);
    expect(res.body.weekly).toHaveLength(7);
    expect(res.body.weekly[0]).toEqual({
      weekday: 1,
      is_open: true,
      opens_at: '12:00',
      closes_at: '00:00',
      second_opens_at: null,
      second_closes_at: null,
    });
  });

  it('shows a closed day and a day with two shifts', async () => {
    await db.pool.query(
      'UPDATE opening_hours SET is_open = 0, opens_at = NULL, closes_at = NULL WHERE venue_id = ? AND weekday = 1',
      [VENUE_ID],
    );
    await db.pool.query(
      `UPDATE opening_hours SET opens_at = '12:00', closes_at = '16:00', second_opens_at = '20:00', second_closes_at = '23:30'
        WHERE venue_id = ? AND weekday = 2`,
      [VENUE_ID],
    );
    const { weekly } = (await read()).body;
    expect(weekly[0]).toMatchObject({ is_open: false, opens_at: null, closes_at: null });
    expect(weekly[1]).toMatchObject({ closes_at: '16:00', second_opens_at: '20:00', second_closes_at: '23:30' });
  });

  it('lists the closures from today on, without their id or their internal note', async () => {
    await addClosure(inDays(-1));
    await addClosure(inDays(5), ['12:00', '18:00']);
    await addClosure(inDays(0));
    const { body } = await read();
    expect(body.closures).toEqual([
      { date: inDays(0), closed_all_day: true, opens_at: null, closes_at: null },
      { date: inDays(5), closed_all_day: false, opens_at: '12:00', closes_at: '18:00' },
    ]);
    expect(JSON.stringify(body)).not.toContain('Obra');
  });

  it('cannot be written', async () => {
    const res = await request(testApp(identity, db.pool)).put('/api/v1/venue/public-hours').send({ weekly: [] });
    expect(res.status).toBe(404);
  });
});
