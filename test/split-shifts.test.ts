import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createVenueStatusService } from '../src/application/venue-status.service.js';
import { seedVenue } from '../src/infrastructure/seed.js';
import { CSRF, ORIGIN, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const HOURS = '/api/v1/venue/hours';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let manager: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  manager = await identity.sign(['hours.manage']);
});

beforeEach(async () => {
  for (const table of ['special_closures', 'opening_hours', 'outbox']) await db.pool.query(`DELETE FROM ${table}`);
  await seedVenue(db.pool, VENUE_ID);
});

afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

const split = {
  is_open: true,
  opens_at: '10:00',
  closes_at: '14:00',
  second_opens_at: '19:00',
  second_closes_at: '02:00',
};

const week = (day: object = split) => ({ days: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, ...day })) });

function put(body: object) {
  return request(testApp(identity, db.pool))
    .put(HOURS)
    .set('Origin', ORIGIN)
    .set('X-CSRF-Token', CSRF)
    .set('Cookie', `__Host-bp_s_at=${manager}; __Host-bp_csrf=${CSRF}`)
    .send(body);
}

describe('two shifts a day', () => {
  it('saves both shifts and shows them in one group', async () => {
    const res = await put(week());

    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'venue', 'putVenueHours');
    expect(res.body.weekly[0]).toEqual({ weekday: 1, ...split, past_midnight: true });
    expect(res.body.groups).toEqual([
      { label: 'Lun–Dom', text: '10:00–14:00 · 19:00–02:00', days: [1, 2, 3, 4, 5, 6, 7], past_midnight: true },
    ]);
  });

  it('drops the second shift when it is not sent, and when the day closes', async () => {
    await put(week());
    const one = await put(week({ is_open: true, opens_at: '10:00', closes_at: '14:00' }));
    expect(one.body.weekly[0]).toMatchObject({ second_opens_at: null, second_closes_at: null });

    const closed = await put(week({ ...split, is_open: false }));
    expect(closed.body.weekly[0]).toMatchObject({ opens_at: null, second_opens_at: null });
  });

  it.each([
    ['only its opening', { second_closes_at: null }],
    ['only its closing', { second_opens_at: null }],
    ['a start before the first closes', { second_opens_at: '13:00' }],
    ['a start when the first closes', { second_opens_at: '14:00' }],
    ['a first shift past midnight', { closes_at: '09:00' }],
    ['a bad time', { second_closes_at: '25:00' }],
  ])('answers 422 for a second shift with %s', async (_case, change) => {
    expect((await put(week({ ...split, ...change }))).status).toBe(422);
  });

  it.each([
    ['09:59', false, null],
    ['10:00', true, '14:00'],
    ['13:59', true, '14:00'],
    ['14:00', false, null],
    ['16:00', false, null],
    ['19:00', true, '02:00'],
    ['23:59', true, '02:00'],
  ])('at %s Madrid time is open: %s', async (time, open, closes) => {
    await put(week());
    const service = createVenueStatusService({ pool: db.pool, now: () => new Date(`2027-01-12T${time}:00+01:00`) });

    const status = await service.status(VENUE_ID);

    expect(status.open_now).toBe(open);
    expect(status.closes_at?.slice(11, 16) ?? null).toBe(closes);
  });

  it('keeps the night shift of the day before open after midnight', async () => {
    await put(week());
    const service = createVenueStatusService({ pool: db.pool, now: () => new Date('2027-01-13T01:30:00+01:00') });

    expect(await service.status(VENUE_ID)).toMatchObject({ open_now: true, closes_at: '2027-01-13T02:00:00+01:00' });
  });
});
