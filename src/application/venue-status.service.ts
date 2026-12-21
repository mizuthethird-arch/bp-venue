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
  findShifts,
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

/** What the public site needs: no staff names and no reasons. */
export interface PublicStatusBody {
  accepting_orders: boolean;
  paused_until: string | null;
  open_now: boolean;
  closes_at: string | null;
  opens_at: string | null;
  demo_mode: boolean;
  closed_reason: 'closed_today' | null;
  online_payment_enabled: boolean;
}

export interface VenueStatusDeps {
  pool: DbPool;
  now?: () => Date;
}

export interface VenueStatusService {
  status(venueId: string): Promise<VenueStatusBody>;
  publicStatus(venueId: string): Promise<PublicStatusBody>;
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

/** The shifts that rule a business date: its special closure when there is one, else the weekly hours. */
async function shiftsOn(db: Db, venueId: string, date: string): Promise<HoursRecord[]> {
  const closure = await findClosureByDate(db, venueId, date);
  if (closure === null) return findShifts(db, venueId, weekdayOf(date));
  if (closure.closedAllDay) return [];
  return [{ opensAt: String(closure.opensAt), closesAt: String(closure.closesAt) }];
}

/**
 * The trading session open at this moment, if any: one of today's shifts, or the part of
 * yesterday's last shift that runs past midnight.
 */
async function openSession(db: Db, venueId: string, at: Date): Promise<OpenSession | null> {
  const clock = madridClock(at);
  const today = (await shiftsOn(db, venueId, clock.date)).find(
    (shift) => clock.minutes >= toMinutes(shift.opensAt) && isOpenAt(shift.opensAt, shift.closesAt, clock.minutes),
  );
  if (today) return { date: clock.date, hours: today };
  const date = shiftDate(clock.date, -1);
  const yesterday = (await shiftsOn(db, venueId, date)).find(
    (shift) => runsPastMidnight(shift) && isOpenAt(shift.opensAt, shift.closesAt, clock.minutes + 24 * 60),
  );
  return yesterday ? { date, hours: yesterday } : null;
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

  /** The next opening of today: the first shift that starts after now, in Madrid time. */
  async function nextOpening(venueId: string, at: Date): Promise<string | null> {
    const clock = madridClock(at);
    const next = (await shiftsOn(pool, venueId, clock.date)).find((shift) => toMinutes(shift.opensAt) > clock.minutes);
    return next === undefined ? null : formatMadridIso(madridInstant(clock.date, next.opensAt));
  }

  return {
    status(venueId) {
      return build(venueId, now());
    },

    async publicStatus(venueId) {
      const at = now();
      const full = await build(venueId, at);
      const settings = await findSettings(pool, venueId);
      return {
        accepting_orders: full.accepting_orders && !full.paused,
        paused_until: full.pause?.until ?? null,
        open_now: full.open_now,
        closes_at: full.closes_at,
        opens_at: full.open_now ? null : await nextOpening(venueId, at),
        demo_mode: full.demo_mode,
        closed_reason: full.closed_reason,
        online_payment_enabled: settings?.onlinePaymentEnabled ?? false,
      };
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
