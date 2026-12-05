import { withTransaction, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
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

/** Ordering rules and toggles. A change of demo_mode or accepting_orders also announces venue.status. */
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
        const pick = (values: VenueSettings) => Object.fromEntries(changed.map((key) => [key, values[key]]));
        await audit(tx, actor, 'venue.settings_changed', beforeAndAfter(pick(before), pick(after)));
        return after;
      });
    },
  };
}
