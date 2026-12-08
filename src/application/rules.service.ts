import type { DbPool } from '@barpraza/service-kit';
import { businessDate, shiftDate } from '../domain/business-clock.js';
import type { DayHours } from '../domain/hours.js';
import { listClosures, listWeek, type Closure } from '../infrastructure/hours.repository.js';
import { readSettings } from '../infrastructure/settings.repository.js';
import { findOpenPause } from '../infrastructure/venue-status.repository.js';

export interface Shift {
  opens_at: string;
  closes_at: string;
}

export interface VenueRules {
  read_at: string;
  accepting_orders: boolean;
  paused: boolean;
  paused_until: string | null;
  min_prep_minutes: number;
  last_order_before_close_min: number;
  slot_minutes: number;
  max_orders_per_slot: number;
  week: Array<{ weekday: number; shifts: Shift[] }>;
  closures: Array<{ date: string; shifts: Shift[] }>;
}

export interface RulesService {
  /** Answers null when the venue has no settings. */
  rules(venueId: string): Promise<VenueRules | null>;
}

function shift(opens: string | null, closes: string | null): Shift[] {
  return opens === null ? [] : [{ opens_at: opens, closes_at: String(closes) }];
}

function shiftsOfDay(day: DayHours): Shift[] {
  if (!day.isOpen) return [];
  return [...shift(day.opensAt, day.closesAt), ...shift(day.secondOpensAt, day.secondClosesAt)];
}

function shiftsOfClosure(closure: Closure): Shift[] {
  return closure.closedAllDay ? [] : shift(closure.opensAt, closure.closesAt);
}

/** What ordering needs to compute pickup times, read in one go. */
export function createRulesService(deps: { pool: DbPool; now?: () => Date }): RulesService {
  const { pool } = deps;
  const now = deps.now ?? ((): Date => new Date());

  return {
    async rules(venueId) {
      const at = now();
      const settings = await readSettings(pool, venueId);
      if (settings === null) return null;
      const pause = await findOpenPause(pool, venueId);
      const paused = pause !== null && (pause.resumeAt === null || pause.resumeAt > at);
      const week = await listWeek(pool, venueId);
      const closures = await listClosures(pool, venueId, shiftDate(businessDate(at), -1));
      return {
        read_at: at.toISOString(),
        accepting_orders: Boolean(settings.accepting_orders),
        paused,
        paused_until: paused ? (pause.resumeAt?.toISOString() ?? null) : null,
        min_prep_minutes: Number(settings.min_prep_minutes),
        last_order_before_close_min: Number(settings.last_order_before_close_min),
        slot_minutes: Number(settings.slot_minutes),
        max_orders_per_slot: Number(settings.max_orders_per_slot),
        week: week.map((day) => ({ weekday: day.weekday, shifts: shiftsOfDay(day) })),
        closures: closures.map((closure) => ({ date: closure.date, shifts: shiftsOfClosure(closure) })),
      };
    },
  };
}
