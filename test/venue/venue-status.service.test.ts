import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Writable } from 'node:stream';
import type { RowDataPacket } from 'mysql2';
import { parseEnv } from '../../src/config/env.js';
import { createPool, type DbPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createEventHub, type RealtimeEvent } from '../../src/realtime/event-hub.js';
import { createVenueStatusService } from '../../src/venue/venue-status.service.js';
import { createAuditLogger } from '../../src/audit/audit-logger.js';
import { createLogger } from '../../src/logger.js';
import { seedLoginFixtures, clearLoginFixtures, VENUE_ID } from '../helpers/login-fixtures.js';

// Status rules with a fixed clock: the trading session that is open, the closing time in
// Madrid, the pause that is in force, and the events each change publishes.

const env = parseEnv(process.env);
const silent = new Writable({
  write: (_c, _e, cb) => {
    cb();
  },
});
const logger = createLogger('info', silent);
const UNKNOWN_VENUE = '99999999-9999-9999-9999-999999999999';
const OWNER = 'encargado@example.com';

let pool: DbPool;
let ownerStaffId = '';

beforeAll(async () => {
  pool = createPool(env);
  await runMigrations(pool);
  await seedLoginFixtures(pool);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT sm.id FROM identity_staff_members sm JOIN identity_users u ON u.id = sm.user_id WHERE u.email = ?`,
    [OWNER],
  );
  ownerStaffId = String(rows[0]?.['id']);
});

beforeEach(async () => {
  await pool.query('DELETE FROM venue_order_pauses WHERE venue_id IN (?, ?)', [
    VENUE_ID,
    UNKNOWN_VENUE,
  ]);
});

afterAll(async () => {
  await pool.query('DELETE FROM venue_order_pauses WHERE venue_id IN (?, ?)', [
    VENUE_ID,
    UNKNOWN_VENUE,
  ]);
  await clearLoginFixtures(pool);
  await pool.end();
});

function service(at: Date): {
  svc: ReturnType<typeof createVenueStatusService>;
  events: RealtimeEvent[];
} {
  const hub = createEventHub();
  const events: RealtimeEvent[] = [];
  hub.subscribe((event) => events.push(event));
  const svc = createVenueStatusService({
    pool,
    hub,
    audit: createAuditLogger(logger),
    now: () => at,
  });
  return { svc, events };
}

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
    });
  });
});

describe('pause and resume with a fixed clock', () => {
  it('publishes the new status on each change', async () => {
    const { svc, events } = service(monday('12:00'));
    await svc.pause(VENUE_ID, ownerStaffId, { duration: '15m', reason: null });
    await svc.resume(VENUE_ID, ownerStaffId);

    expect(events.map((e) => e.type)).toEqual(['venue.status', 'venue.status']);
    expect(events[0]?.data).toMatchObject({ paused: true });
    expect(events[1]?.data).toMatchObject({ paused: false });
  });

  it('puts the 15 minute end on the clock of the request', async () => {
    const { svc } = service(monday('12:00'));
    const body = await svc.pause(VENUE_ID, ownerStaffId, { duration: '15m', reason: null });
    expect(body.pause?.until).toBe(monday('12:15').toISOString());
  });

  it('releases a pause whose end has passed at the moment of reading', async () => {
    const { svc } = service(monday('12:00'));
    await svc.pause(VENUE_ID, ownerStaffId, { duration: '15m', reason: null });
    const later = service(monday('12:20')).svc;
    expect((await later.status(VENUE_ID)).paused).toBe(false);
  });

  it('keeps a rest-of-day pause until someone resumes the venue', async () => {
    const { svc } = service(monday('12:00'));
    await svc.pause(VENUE_ID, ownerStaffId, { duration: 'rest_of_day', reason: null });
    const later = service(monday('23:00')).svc;
    expect((await later.status(VENUE_ID)).paused).toBe(true);
    await later.resume(VENUE_ID, ownerStaffId);
    expect((await later.status(VENUE_ID)).paused).toBe(false);
  });
});
