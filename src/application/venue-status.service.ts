import { randomUUID } from 'node:crypto';
import { withTransaction, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import {
  businessDate,
  formatMadridIso,
  isOpenAt,
  madridClock,
  madridInstant,
  shiftDate,
  toMinutes,
} from '../domain/business-clock.js';
import { weekdayOf } from '../domain/hours.js';
import { findClosureByDate } from '../infrastructure/hours.repository.js';
import {
  endOpenPauses,
  findHours,
  findOpenPause,
  findSettings,
  insertPause,
  listPauses,
  type Db,
  type HoursRecord,
  type OpenPauseRecord,
  type PauseEntry,
} from '../infrastructure/venue-status.repository.js';
import { audit, outboxOf, type Actor } from './events.js';

export type { Actor } from './events.js';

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
  closed_reason: 'closed_today' | null;
}

export interface VenueStatusDeps {
  pool: DbPool;
  now?: () => Date;
}

export interface VenueStatusService {
  status(venueId: string): Promise<VenueStatusBody>;
  pause(actor: Actor, input: { duration: PauseDuration; reason: string | null }): Promise<VenueStatusBody>;
  resume(actor: Actor): Promise<VenueStatusBody>;
  history(venueId: string): Promise<PauseEntry[]>;
}

interface OpenSession {
  /** The business date the session belongs to, as YYYY-MM-DD. */
  date: string;
  hours: HoursRecord;
}

function runsPastMidnight(hours: HoursRecord): boolean {
  return hours.closesAt <= hours.opensAt;
}

/** The hours that rule a business date: its special closure when there is one, else the weekly hours. */
async function hoursOn(db: Db, venueId: string, date: string): Promise<HoursRecord | null> {
  const closure = await findClosureByDate(db, venueId, date);
  if (closure === null) return findHours(db, venueId, weekdayOf(date));
  return { opensAt: String(closure.opensAt), closesAt: String(closure.closesAt), isOpen: !closure.closedAllDay };
}

/**
 * The trading session open at this moment, if any: today's hours, or the part of
 * yesterday's hours that runs past midnight.
 */
async function openSession(db: Db, venueId: string, at: Date): Promise<OpenSession | null> {
  const clock = madridClock(at);
  const today = await hoursOn(db, venueId, clock.date);
  if (
    today?.isOpen &&
    clock.minutes >= toMinutes(today.opensAt) &&
    isOpenAt(today.opensAt, today.closesAt, clock.minutes)
  ) {
    return { date: clock.date, hours: today };
  }
  const date = shiftDate(clock.date, -1);
  const yesterday = await hoursOn(db, venueId, date);
  if (
    yesterday?.isOpen &&
    runsPastMidnight(yesterday) &&
    isOpenAt(yesterday.opensAt, yesterday.closesAt, clock.minutes + 24 * 60)
  ) {
    return { date, hours: yesterday };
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

interface Change {
  action: 'venue.pause' | 'venue.resume';
  acceptingOrders: boolean;
  pausedUntil: Date | null;
  reason: string | null;
  auditData: Record<string, string>;
}

/** Writes the venue.status event and the audit entry on the transaction of the change. */
async function announce(tx: PoolConnection, actor: Actor, change: Change): Promise<void> {
  await outboxOf(actor).enqueue(tx, 'venue.status', {
    venue_id: actor.venueId,
    accepting_orders: change.acceptingOrders,
    paused_until: change.pausedUntil?.toISOString() ?? null,
    reason: change.reason,
  });
  await audit(tx, actor, change.action, change.auditData);
}

/**
 * Venue status and order pauses. Each change writes the pause rows, the venue.status event and the
 * audit entry in one transaction. A new pause ends the open one, so pressing twice leaves a single open pause.
 */
export function createVenueStatusService(deps: VenueStatusDeps): VenueStatusService {
  const { pool } = deps;
  const now = deps.now ?? ((): Date => new Date());

  async function build(venueId: string, at: Date): Promise<VenueStatusBody> {
    const settings = await findSettings(pool, venueId);
    const pause = inForce(await findOpenPause(pool, venueId), at);
    const session = await openSession(pool, venueId, at);
    const closure = session === null ? await findClosureByDate(pool, venueId, businessDate(at)) : null;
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
      closed_reason: closure?.closedAllDay ? 'closed_today' : null,
    };
  }

  return {
    status(venueId) {
      return build(venueId, now());
    },

    history(venueId) {
      return listPauses(pool, venueId);
    },

    async pause(actor, input) {
      const at = now();
      const resumeAt =
        input.duration === 'rest_of_day' ? null : new Date(at.getTime() + PAUSE_MINUTES[input.duration] * MINUTE_MS);
      await withTransaction(pool, async (tx) => {
        await findSettings(tx, actor.venueId, true);
        await endOpenPauses(tx, actor.venueId, actor.staffId, at);
        await insertPause(tx, {
          id: randomUUID(),
          venueId: actor.venueId,
          resumeAt,
          reason: input.reason,
          staffId: actor.staffId,
          staffName: actor.name,
          at,
        });
        await announce(tx, actor, {
          action: 'venue.pause',
          acceptingOrders: false,
          pausedUntil: resumeAt,
          reason: input.reason,
          auditData: { duration: input.duration },
        });
      });
      return build(actor.venueId, at);
    },

    async resume(actor) {
      const at = now();
      await withTransaction(pool, async (tx) => {
        const settings = await findSettings(tx, actor.venueId, true);
        await endOpenPauses(tx, actor.venueId, actor.staffId, at);
        await announce(tx, actor, {
          action: 'venue.resume',
          acceptingOrders: settings?.acceptingOrders ?? true,
          pausedUntil: null,
          reason: null,
          auditData: {},
        });
      });
      return build(actor.venueId, at);
    },
  };
}
