import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createVenueStatusService, type Actor } from '../src/application/venue-status.service.js';
import { seedVenue } from '../src/infrastructure/seed.js';
import { STAFF_ID, VENUE_ID } from './helpers.js';

const UNKNOWN_VENUE = '99999999-9999-9999-9999-999999999999';
const actor: Actor = { venueId: VENUE_ID, staffId: STAFF_ID, name: 'Encargado', requestId: 'r1' };

let mysql: MysqlHandle;
let db: TestDatabase;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  await seedVenue(db.pool, VENUE_ID);
  await seedVenue(db.pool, VENUE_ID);
});

beforeEach(async () => {
  await db.pool.query('DELETE FROM order_pauses');
});

afterAll(async () => {
  await db.drop();
  await mysql.stop();
});

const service = (at: Date) => ({ svc: createVenueStatusService({ pool: db.pool, now: () => at }) });

// 2026-11-09 is a Monday. Madrid is UTC+1 in November.
const monday = (hhmm: string): Date => new Date(`2026-11-09T${hhmm}:00+01:00`);

describe('openness and closing time in Madrid', () => {
  it('is open in the afternoon and closes at the next midnight', async () => {
    const { svc } = service(monday('12:30'));
    const body = await svc.status(VENUE_ID);
    expect(body.open_now).toBe(true);
    expect(body.closes_at).toBe('2026-11-10T00:00:00+01:00');
  });

  it('is open after midnight on Monday under the Sunday hours that run to 02:00', async () => {
    const { svc } = service(monday('00:30'));
    const body = await svc.status(VENUE_ID);
    expect(body.open_now).toBe(true);
    expect(body.closes_at).toBe('2026-11-09T02:00:00+01:00');
  });

  it('is closed at 03:00 on Monday, after the Sunday hours ended', async () => {
    const { svc } = service(monday('03:00'));
    const body = await svc.status(VENUE_ID);
    expect(body.open_now).toBe(false);
    expect(body.closes_at).toBeNull();
  });

  it('reports the defaults and closed for a venue with no settings or hours', async () => {
    const { svc } = service(monday('12:30'));
    expect(await svc.status(UNKNOWN_VENUE)).toEqual({
      accepting_orders: true,
      paused: false,
      pause: null,
      open_now: false,
      closes_at: null,
      demo_mode: true,
      closed_reason: null,
    });
  });
});

describe('pause and resume with a fixed clock', () => {
  it('puts the 15 minute end on the clock of the request', async () => {
    const body = await service(monday('12:00')).svc.pause(actor, { duration: '15m', reason: null });
    expect(body.pause?.until).toBe(monday('12:15').toISOString());
  });

  it('releases a pause whose end has passed at the moment of reading', async () => {
    await service(monday('12:00')).svc.pause(actor, { duration: '15m', reason: null });
    expect((await service(monday('12:20')).svc.status(VENUE_ID)).paused).toBe(false);
  });

  it('keeps a rest-of-day pause until someone resumes the venue', async () => {
    await service(monday('12:00')).svc.pause(actor, { duration: 'rest_of_day', reason: null });
    const later = service(monday('23:00')).svc;
    expect((await later.status(VENUE_ID)).paused).toBe(true);
    await later.resume(actor);
    expect((await later.status(VENUE_ID)).paused).toBe(false);
  });

  it('resumes a venue that has no settings row', async () => {
    const body = await service(monday('12:00')).svc.resume({ ...actor, venueId: UNKNOWN_VENUE });
    expect(body.accepting_orders).toBe(true);
  });
});

describe('hours that end the same day', () => {
  it('is closed on a Tuesday at 03:00 and closes at 23:00 with hours that stop before midnight', async () => {
    await db.pool.query("UPDATE opening_hours SET closes_at = '23:00:00' WHERE weekday IN (1, 2)");
    expect((await service(new Date('2026-11-10T03:00:00+01:00')).svc.status(VENUE_ID)).open_now).toBe(false);
    const body = await service(monday('12:30')).svc.status(VENUE_ID);
    expect(body.closes_at).toBe('2026-11-09T23:00:00+01:00');
    await db.pool.query("UPDATE opening_hours SET closes_at = '00:00:00' WHERE weekday IN (1, 2)");
  });
});

describe('the small hours before opening', () => {
  it('does not count a day that has not opened yet, even when its hours run past midnight', async () => {
    await db.pool.query('UPDATE opening_hours SET is_open = 0 WHERE weekday = 4');
    const body = await service(new Date('2026-11-13T00:30:00+01:00')).svc.status(VENUE_ID);
    expect(body.open_now).toBe(false);
    await db.pool.query('UPDATE opening_hours SET is_open = 1 WHERE weekday = 4');
  });
});
