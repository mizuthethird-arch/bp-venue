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
import { z } from 'zod';
import { createHoursService } from '../src/application/hours.service.js';
import { createVenueStatusService } from '../src/application/venue-status.service.js';
import { businessDate, shiftDate } from '../src/domain/business-clock.js';
import { groupDays } from '../src/domain/hours.js';
import { seedVenue } from '../src/infrastructure/seed.js';
import { CSRF, ORIGIN, STAFF_ID, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const HOURS = '/api/v1/venue/hours';
const CLOSURES = '/api/v1/venue/closures';

/** What the panel HoursCard reads from GET /venue/hours. */
const panelHours = z.object({
  groups: z.array(z.object({ label: z.string().max(40), text: z.string().max(120) })),
});

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let manager: string;
let floor: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  manager = await identity.sign(['hours.manage']);
  floor = await identity.sign([]);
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

const app = () => testApp(identity, db.pool);

function call(method: 'get' | 'put' | 'post' | 'delete', path: string, access: string) {
  const agent = request(app());
  return agent[method](path)
    .set('Origin', ORIGIN)
    .set('X-CSRF-Token', CSRF)
    .set('Cookie', `__Host-bp_s_at=${access}; __Host-bp_csrf=${CSRF}`);
}

const seededWeek = () =>
  [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
    weekday,
    is_open: true,
    opens_at: '12:00',
    closes_at: weekday <= 4 ? '00:00' : '02:00',
  }));

interface Envelope {
  data: Record<string, unknown>;
}

async function events(type: string): Promise<Envelope[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT payload FROM outbox WHERE type = ?', [type]);
  return rows.map((row) => row['payload'] as Envelope);
}

const future = () => shiftDate(businessDate(new Date()), 10);
const closedDay = () => ({ date: future(), closed_all_day: true });

describe('GET /api/v1/venue/hours', () => {
  it('gives any staff member the seeded week in two groups that run past midnight', async () => {
    const res = await call('get', HOURS, floor);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'venue', 'getVenueHours');
    expect(panelHours.parse(res.body).groups).toEqual([
      { label: 'Lun–Jue', text: '12:00–00:00' },
      { label: 'Vie–Dom', text: '12:00–02:00' },
    ]);
    expect(res.body.groups.map((g: { days: number[] }) => g.days)).toEqual([
      [1, 2, 3, 4],
      [5, 6, 7],
    ]);
    expect(res.body.groups.every((g: { past_midnight: boolean }) => g.past_midnight)).toBe(true);
    expect(res.body.upcoming_closures).toEqual([]);
  });

  it('answers 401 without a session', async () => {
    expect((await request(app()).get(HOURS)).status).toBe(401);
  });
});

describe('PUT /api/v1/venue/hours', () => {
  it('saves the week, announces each changed day and audits before and after', async () => {
    const days = seededWeek().reverse();
    const week = days.map((day) =>
      day.weekday === 1 ? { weekday: 1, is_open: false } : day.weekday === 2 ? { ...day, closes_at: '23:00' } : day,
    );
    const res = await call('put', HOURS, manager).send({ days: week });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'venue', 'putVenueHours');
    expect(res.body.weekly[0]).toEqual({
      weekday: 1,
      opens_at: null,
      closes_at: null,
      is_open: false,
      second_opens_at: null,
      second_closes_at: null,
      past_midnight: false,
    });
    expect(res.body.groups[0]).toMatchObject({ label: 'Lun', text: 'Cerrado' });
    const changed = await events('venue.hours_changed');
    changed.forEach((event) => expectEventMatches(event, 'venue.hours_changed'));
    expect(changed.map((event) => event.data['weekday']).sort()).toEqual([1, 2]);
    const [entry] = await events('audit.entry');
    expect(entry?.data).toMatchObject({ action: 'venue.hours_changed', actor_id: STAFF_ID });
    const data = entry?.data['data'] as { before: string; after: string };
    expect(JSON.parse(data.before)[1].closes_at).toBe('00:00');
    expect(JSON.parse(data.after)[1].closes_at).toBe('23:00');
  });

  it('announces nothing when nothing changes', async () => {
    expect((await call('put', HOURS, manager).send({ days: seededWeek() })).status).toBe(200);
    expect(await events('venue.hours_changed')).toEqual([]);
    expect(await events('audit.entry')).toEqual([]);
  });

  it('creates the days a venue does not have yet', async () => {
    await db.pool.query('DELETE FROM opening_hours');
    const res = await call('put', HOURS, manager).send({ days: seededWeek() });
    expect(res.body.weekly).toHaveLength(7);
    expect(await events('venue.hours_changed')).toHaveLength(7);
  });

  it.each([
    ['six days', () => ({ days: seededWeek().slice(1) })],
    ['a repeated day', () => ({ days: seededWeek().map((d) => ({ ...d, weekday: 1 })) })],
    ['an open day without times', () => ({ days: seededWeek().map((d) => ({ ...d, opens_at: null })) })],
    ['a bad time', () => ({ days: seededWeek().map((d) => ({ ...d, closes_at: '24:00' })) })],
    ['an unknown field', () => ({ days: seededWeek(), extra: true })],
  ])('answers 422 for %s', async (_case, body) => {
    const res = await call('put', HOURS, manager).send(body());
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('validation_error');
    expectMatchesOpenApi(res, 'venue', 'putVenueHours');
  });

  it('needs hours.manage and the CSRF token', async () => {
    expect((await call('put', HOURS, floor).send({ days: seededWeek() })).status).toBe(403);
    const res = await request(app()).put(HOURS).set('Cookie', `__Host-bp_s_at=${manager}`).send({});
    expect(res.body.error.code).toBe('csrf');
  });
});

describe('special closures', () => {
  it('adds, lists, shows in the hours and removes a closure, announcing its weekday', async () => {
    const created = await call('post', CLOSURES, manager).send({ ...closedDay(), note: '<b>Fiesta</b>' });
    expect(created.status).toBe(200);
    expectMatchesOpenApi(created, 'venue', 'postVenueClosures');
    expect(created.body).toMatchObject({ date: future(), closed_all_day: true, opens_at: null, note: '<b>Fiesta</b>' });

    const list = await call('get', CLOSURES, manager);
    expectMatchesOpenApi(list, 'venue', 'getVenueClosures');
    expect(list.body.closures).toEqual([created.body]);
    expect((await call('get', HOURS, floor)).body.upcoming_closures).toEqual([created.body]);

    const removed = await call('delete', `${CLOSURES}/${String(created.body.id)}`, manager);
    expectMatchesOpenApi(removed, 'venue', 'deleteVenueClosuresById');
    expect(removed.body).toEqual({ id: created.body.id });
    expect((await call('get', CLOSURES, manager)).body.closures).toEqual([]);

    const weekday = new Date(`${future()}T00:00:00Z`).getUTCDay() || 7;
    expect((await events('venue.hours_changed')).map((event) => event.data['weekday'])).toEqual([weekday, weekday]);
    expect((await events('audit.entry')).map((entry) => entry.data['action']).sort()).toEqual([
      'venue.closure_added',
      'venue.closure_removed',
    ]);
  });

  it('keeps special hours for a date', async () => {
    const res = await call('post', CLOSURES, manager).send({
      date: future(),
      closed_all_day: false,
      opens_at: '18:00',
      closes_at: '23:00',
    });
    expect(res.body).toMatchObject({ opens_at: '18:00', closes_at: '23:00', note: null });
  });

  it('answers 422 for a second closure on the same date', async () => {
    await call('post', CLOSURES, manager).send(closedDay());
    const res = await call('post', CLOSURES, manager).send(closedDay());
    expect(res.status).toBe(422);
    expect(await events('venue.hours_changed')).toHaveLength(1);
  });

  it.each([
    ['a past date', { date: '2020-01-01', closed_all_day: true }],
    ['a date that does not exist', { date: '2027-02-30', closed_all_day: true }],
    ['special hours without times', { date: '2027-03-01', closed_all_day: false }],
    ['a long note', { date: '2027-03-01', closed_all_day: true, note: 'x'.repeat(201) }],
  ])('answers 422 for %s', async (_case, body) => {
    const res = await call('post', CLOSURES, manager).send(body);
    expect(res.status).toBe(422);
  });

  it('answers 404 for a closure that does not exist', async () => {
    const res = await call('delete', `${CLOSURES}/nope`, manager);
    expect(res.status).toBe(404);
    expectMatchesOpenApi(res, 'venue', 'deleteVenueClosuresById');
  });

  it('needs hours.manage', async () => {
    expect((await call('get', CLOSURES, floor)).status).toBe(403);
    expect((await call('post', CLOSURES, floor).send(closedDay())).status).toBe(403);
    expect((await call('delete', `${CLOSURES}/x`, floor)).status).toBe(403);
  });

  it('passes on a database failure without details', async () => {
    await db.pool.query('RENAME TABLE outbox TO outbox_away');
    const res = await call('post', CLOSURES, manager).send(closedDay());
    await db.pool.query('RENAME TABLE outbox_away TO outbox');
    expect(res.status).toBe(500);
    expect(res.text).not.toContain('outbox');
  });
});

describe('a closure and the venue status', () => {
  const statusAt = (iso: string) =>
    createVenueStatusService({ pool: db.pool, now: () => new Date(iso) }).status(VENUE_ID);

  const close = (date: string) =>
    createHoursService({ pool: db.pool }).addClosure(
      { venueId: VENUE_ID, staffId: STAFF_ID, name: '', requestId: 'r' },
      { date, closedAllDay: true, opensAt: null, closesAt: null, note: null },
    );

  it('closes only 24 December, from noon to the small hours of the 25th', async () => {
    await close('2026-12-24');
    expect(await statusAt('2026-12-23T20:00:00+01:00')).toMatchObject({ open_now: true, closed_reason: null });
    expect(await statusAt('2026-12-24T20:00:00+01:00')).toMatchObject({
      open_now: false,
      closes_at: null,
      closed_reason: 'closed_today',
    });
    expect(await statusAt('2026-12-25T00:30:00+01:00')).toMatchObject({ closed_reason: 'closed_today' });
    expect(await statusAt('2026-12-25T13:00:00+01:00')).toMatchObject({ open_now: true, closed_reason: null });
  });

  it('closes the Saturday before the clocks go back on 25 October 2026, not the Sunday', async () => {
    await close('2026-10-24');
    expect(await statusAt('2026-10-24T22:00:00+02:00')).toMatchObject({ open_now: false });
    expect(await statusAt('2026-10-25T00:30:00+02:00')).toMatchObject({ closed_reason: 'closed_today' });
    expect(await statusAt('2026-10-25T13:00:00+01:00')).toMatchObject({
      open_now: true,
      closes_at: '2026-10-26T02:00:00+01:00',
    });
  });

  it('keeps the Saturday night open through the repeated hour when only the Sunday is closed', async () => {
    await close('2026-10-25');
    expect(await statusAt('2026-10-25T01:30:00+02:00')).toMatchObject({ open_now: true });
    expect(await statusAt('2026-10-25T13:00:00+01:00')).toMatchObject({ closed_reason: 'closed_today' });
  });
});

describe('groupDays', () => {
  it('does not join days with a gap between them', () => {
    const open = { opensAt: '12:00', closesAt: '23:00', isOpen: true, secondOpensAt: null, secondClosesAt: null };
    const groups = groupDays([
      { weekday: 1, ...open },
      { weekday: 3, ...open },
    ]);
    expect(groups.map((group) => group.label)).toEqual(['Lun', 'Mié']);
    expect(groups[0]?.past_midnight).toBe(false);
  });
});
