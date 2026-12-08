import { withTransaction, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { businessDate } from '../domain/business-clock.js';
import { weekdayOf } from '../domain/hours.js';
import {
  readSettings,
  updateSettings,
  type SettingColumn,
  type SettingsChange,
  type VenueSettings,
} from '../infrastructure/settings.repository.js';
import { findOpenPause } from '../infrastructure/venue-status.repository.js';
import { audit, beforeAndAfter, outboxOf, type Actor } from './events.js';

export interface SettingsService {
  settings(venueId: string): Promise<VenueSettings | null>;
  /** Saves the values that differ. Answers null when the venue has no settings. */
  change(actor: Actor, change: SettingsChange): Promise<VenueSettings | null>;
}

async function announceStatus(tx: PoolConnection, actor: Actor, settings: VenueSettings, at: Date): Promise<void> {
  const pause = await findOpenPause(tx, actor.venueId);
  const paused = pause !== null && (pause.resumeAt === null || pause.resumeAt > at);
  await outboxOf(actor).enqueue(tx, 'venue.status', {
    venue_id: actor.venueId,
    accepting_orders: Boolean(settings.accepting_orders) && !paused,
    paused_until: paused ? (pause.resumeAt?.toISOString() ?? null) : null,
    reason: paused ? pause.reason : null,
  });
}

const RULE_COLUMNS: readonly SettingColumn[] = [
  'min_prep_minutes',
  'last_order_before_close_min',
  'slot_minutes',
  'max_orders_per_slot',
];

async function announceRules(tx: PoolConnection, actor: Actor): Promise<void> {
  await outboxOf(actor).enqueue(tx, 'venue.hours_changed', {
    venue_id: actor.venueId,
    weekday: weekdayOf(businessDate(new Date())),
    applies_to: 'order_rules',
  });
}

/**
 * Ordering rules and toggles. A change of demo_mode or accepting_orders also announces venue.status,
 * and a change of an ordering rule announces venue.hours_changed.
 */
export function createSettingsService(deps: { pool: DbPool }): SettingsService {
  const { pool } = deps;

  return {
    settings(venueId) {
      return readSettings(pool, venueId);
    },

    change(actor, change) {
      return withTransaction(pool, async (tx) => {
        const before = await readSettings(tx, actor.venueId, true);
        if (before === null) return null;
        const changed = (Object.keys(change) as SettingColumn[]).filter((key) => change[key] !== before[key]);
        if (changed.length === 0) return before;
        await updateSettings(tx, actor.venueId, actor.staffId, change);
        const after: VenueSettings = { ...before, ...change };
        if (changed.includes('demo_mode') || changed.includes('accepting_orders')) {
          await announceStatus(tx, actor, after, new Date());
        }
        if (changed.some((key) => RULE_COLUMNS.includes(key))) await announceRules(tx, actor);
        const pick = (values: VenueSettings) => Object.fromEntries(changed.map((key) => [key, values[key]]));
        await audit(tx, actor, 'venue.settings_changed', beforeAndAfter(pick(before), pick(after)));
        return after;
      });
    },
  };
}
