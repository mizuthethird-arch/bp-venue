import { randomUUID } from 'node:crypto';
import { withTransaction, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { businessDate } from '../domain/business-clock.js';
import { groupDays, runsPastMidnight, weekdayOf, type DayHours, type HoursGroup } from '../domain/hours.js';
import {
  deleteClosure,
  findClosureById,
  insertClosure,
  listClosures,
  listWeek,
  saveDay,
  type Closure,
} from '../infrastructure/hours.repository.js';
import { audit, beforeAndAfter, outboxOf, type Actor } from './events.js';

export interface DayBody {
  weekday: number;
  opens_at: string | null;
  closes_at: string | null;
  is_open: boolean;
  second_opens_at: string | null;
  second_closes_at: string | null;
  past_midnight: boolean;
}

export interface ClosureBody {
  id: string;
  date: string;
  closed_all_day: boolean;
  opens_at: string | null;
  closes_at: string | null;
  note: string | null;
}

export interface HoursBody {
  weekly: DayBody[];
  groups: HoursGroup[];
  upcoming_closures: ClosureBody[];
}

export interface PublicHoursBody {
  weekly: Omit<DayBody, 'past_midnight'>[];
  closures: Omit<ClosureBody, 'id' | 'note'>[];
}

export type NewClosure = Omit<Closure, 'id'>;

export interface HoursService {
  hours(venueId: string): Promise<HoursBody>;
  /** The week and the coming closures for the public site, without ids or internal notes. */
  publicHours(venueId: string): Promise<PublicHoursBody>;
  /** Saves the whole week and announces each day that changed. */
  replaceWeek(actor: Actor, week: DayHours[]): Promise<HoursBody>;
  closures(venueId: string): Promise<ClosureBody[]>;
  /** Answers null when the date already has a closure. */
  addClosure(actor: Actor, closure: NewClosure): Promise<ClosureBody | null>;
  /** Answers false when the venue has no such closure. */
  removeClosure(actor: Actor, id: string): Promise<boolean>;
}

function toDayBody(day: DayHours): DayBody {
  return {
    weekday: day.weekday,
    opens_at: day.opensAt,
    closes_at: day.closesAt,
    is_open: day.isOpen,
    second_opens_at: day.secondOpensAt,
    second_closes_at: day.secondClosesAt,
    past_midnight: runsPastMidnight(day),
  };
}

function toClosureBody(closure: Closure): ClosureBody {
  return {
    id: closure.id,
    date: closure.date,
    closed_all_day: closure.closedAllDay,
    opens_at: closure.opensAt,
    closes_at: closure.closesAt,
    note: closure.note,
  };
}

function sameHours(a: DayHours | undefined, b: DayHours): boolean {
  const keys = ['isOpen', 'opensAt', 'closesAt', 'secondOpensAt', 'secondClosesAt'] as const;
  return a !== undefined && keys.every((key) => a[key] === b[key]);
}

async function announceDay(tx: PoolConnection, actor: Actor, weekday: number): Promise<void> {
  await outboxOf(actor).enqueue(tx, 'venue.hours_changed', { venue_id: actor.venueId, weekday, applies_to: 'venue' });
}

function isDuplicate(error: unknown): boolean {
  return (error as { code?: string }).code === 'ER_DUP_ENTRY';
}

/** Weekly hours and special closures. Each change writes its events and audit entry in one transaction. */
export function createHoursService(deps: { pool: DbPool; now?: () => Date }): HoursService {
  const { pool } = deps;
  const now = deps.now ?? ((): Date => new Date());

  async function closures(venueId: string): Promise<ClosureBody[]> {
    return (await listClosures(pool, venueId, businessDate(now()))).map(toClosureBody);
  }

  async function hours(venueId: string): Promise<HoursBody> {
    const week = await listWeek(pool, venueId);
    return { weekly: week.map(toDayBody), groups: groupDays(week), upcoming_closures: await closures(venueId) };
  }

  return {
    hours,
    closures,

    async publicHours(venueId) {
      const { weekly, upcoming_closures } = await hours(venueId);
      return {
        weekly: weekly.map(({ weekday, is_open, opens_at, closes_at, second_opens_at, second_closes_at }) => ({
          weekday,
          is_open,
          opens_at,
          closes_at,
          second_opens_at,
          second_closes_at,
        })),
        closures: upcoming_closures.map(({ date, closed_all_day, opens_at, closes_at }) => ({
          date,
          closed_all_day,
          opens_at,
          closes_at,
        })),
      };
    },

    async replaceWeek(actor, week) {
      await withTransaction(pool, async (tx) => {
        const before = await listWeek(tx, actor.venueId, true);
        const changed = week.filter(
          (day) =>
            !sameHours(
              before.find((old) => old.weekday === day.weekday),
              day,
            ),
        );
        if (changed.length === 0) return;
        for (const day of changed) {
          await saveDay(tx, actor.venueId, day);
          await announceDay(tx, actor, day.weekday);
        }
        const old = before.filter((day) => changed.some((next) => next.weekday === day.weekday));
        await audit(tx, actor, 'venue.hours_changed', beforeAndAfter(old.map(toDayBody), changed.map(toDayBody)));
      });
      return hours(actor.venueId);
    },

    async addClosure(actor, input) {
      const closure: Closure = { id: randomUUID(), ...input };
      try {
        await withTransaction(pool, async (tx) => {
          await insertClosure(tx, actor.venueId, actor.staffId, closure);
          await announceDay(tx, actor, weekdayOf(closure.date));
          await audit(tx, actor, 'venue.closure_added', beforeAndAfter(null, toClosureBody(closure)));
        });
      } catch (error) {
        if (isDuplicate(error)) return null;
        throw error;
      }
      return toClosureBody(closure);
    },

    removeClosure(actor, id) {
      return withTransaction(pool, async (tx) => {
        const closure = await findClosureById(tx, actor.venueId, id);
        if (closure === null) return false;
        await deleteClosure(tx, id);
        await announceDay(tx, actor, weekdayOf(closure.date));
        await audit(tx, actor, 'venue.closure_removed', beforeAndAfter(toClosureBody(closure), null));
        return true;
      });
    },
  };
}
