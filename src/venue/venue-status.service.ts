import { randomUUID } from 'node:crypto';
import type { AuditLogger } from '../audit/audit-logger.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import type { EventHub } from '../realtime/event-hub.js';
import { formatMadridIso, isOpenAt, madridClock, madridInstant } from './business-clock.js';
import {
  endOpenPauses,
  findHours,
  findOpenPause,
  findSettings,
  insertPause,
  type HoursRecord,
  type OpenPauseRecord,
} from './venue-status.repository.js';

export type PauseDuration = '15m' | '30m' | 'rest_of_day';

const MINUTE_MS = 60 * 1000;
const PAUSE_MINUTES: Record<Exclude<PauseDuration, 'rest_of_day'>, number> = {
  '15m': 15,
  '30m': 30,
};

export interface VenueStatusBody {
  accepting_orders: boolean;
  paused: boolean;
  pause: { until: string | null; reason: string | null; by: string } | null;
  open_now: boolean;
  closes_at: string | null;
  demo_mode: boolean;
}

export interface VenueStatusDeps {
  pool: DbPool;
  hub: EventHub;
  audit: AuditLogger;
  now?: () => Date;
}

export interface VenueStatusService {
  status(venueId: string): Promise<VenueStatusBody>;
  pause(
    venueId: string,
    staffId: string,
    input: { duration: PauseDuration; reason: string | null },
  ): Promise<VenueStatusBody>;
  resume(venueId: string, staffId: string): Promise<VenueStatusBody>;
}

interface OpenSession {
  /** The business date the session belongs to, as YYYY-MM-DD. */
  date: string;
  hours: HoursRecord;
}

function shiftDate(date: string, days: number): string {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function runsPastMidnight(hours: HoursRecord): boolean {
  return hours.closesAt <= hours.opensAt;
}

/**
 * The trading session open at this moment, if any: today's hours, or the part of
 * yesterday's hours that runs past midnight.
 */
async function openSession(pool: DbPool, venueId: string, at: Date): Promise<OpenSession | null> {
  const clock = madridClock(at);
  const today = await findHours(pool, venueId, clock.weekday);
  if (today?.isOpen && isOpenAt(today.opensAt, today.closesAt, clock.minutes)) {
    return { date: clock.date, hours: today };
  }
  const yesterdayWeekday = clock.weekday === 1 ? 7 : clock.weekday - 1;
  const yesterday = await findHours(pool, venueId, yesterdayWeekday);
  if (
    yesterday?.isOpen &&
    runsPastMidnight(yesterday) &&
    isOpenAt(yesterday.opensAt, yesterday.closesAt, clock.minutes + 24 * 60)
  ) {
    return { date: shiftDate(clock.date, -1), hours: yesterday };
  }
  return null;
}

function closingInstant(session: OpenSession): Date {
  const date = runsPastMidnight(session.hours) ? shiftDate(session.date, 1) : session.date;
  return madridInstant(date, session.hours.closesAt);
}

/** A pause with no end stays in force until someone resumes the venue. */
function inForce(pause: OpenPauseRecord | null, at: Date): OpenPauseRecord | null {
  if (pause === null) return null;
  if (pause.resumeAt !== null && pause.resumeAt.getTime() <= at.getTime()) return null;
  return pause;
}

/**
 * Venue status, order pauses and the broadcast of each change on the console stream.
 * A new pause ends the open one, so pressing twice leaves a single open pause.
 */
export function createVenueStatusService(deps: VenueStatusDeps): VenueStatusService {
  const { pool, hub, audit } = deps;
  const now = deps.now ?? ((): Date => new Date());

  async function build(venueId: string, at: Date): Promise<VenueStatusBody> {
    const settings = await findSettings(pool, venueId);
    const pause = inForce(await findOpenPause(pool, venueId), at);
    const session = await openSession(pool, venueId, at);
    return {
      accepting_orders: settings?.acceptingOrders ?? true,
      paused: pause !== null,
      pause:
        pause === null
          ? null
          : {
              until: pause.resumeAt === null ? null : pause.resumeAt.toISOString(),
              reason: pause.reason,
              by: pause.byName,
            },
      open_now: session !== null,
      closes_at: session === null ? null : formatMadridIso(closingInstant(session)),
      demo_mode: settings?.demoMode ?? true,
    };
  }

  async function publish(venueId: string, at: Date): Promise<VenueStatusBody> {
    const body = await build(venueId, at);
    hub.publish({ type: 'venue.status', data: body, at: at.toISOString() });
    return body;
  }

  return {
    status(venueId) {
      return build(venueId, now());
    },

    async pause(venueId, staffId, input) {
      const at = now();
      const resumeAt =
        input.duration === 'rest_of_day'
          ? null
          : new Date(at.getTime() + PAUSE_MINUTES[input.duration] * MINUTE_MS);
      await withTransaction(pool, async (conn) => {
        await endOpenPauses(conn, venueId, staffId, at);
        await insertPause(conn, {
          id: randomUUID(),
          venueId,
          resumeAt,
          reason: input.reason,
          staffId,
          at,
        });
      });
      audit.record({ type: 'venue.pause', staffId, duration: input.duration });
      return publish(venueId, at);
    },

    async resume(venueId, staffId) {
      const at = now();
      await endOpenPauses(pool, venueId, staffId, at);
      audit.record({ type: 'venue.resume', staffId });
      return publish(venueId, at);
    },
  };
}
