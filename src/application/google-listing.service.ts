import { createHash } from 'node:crypto';
import type { DbPool } from '@barpraza/service-kit';
import { googleHours } from '../domain/google-hours.js';
import type { IsEnabled } from '../infrastructure/flags.js';
import { findGoogleListing, saveGoogleListing } from '../infrastructure/google-listing.repository.js';
import type { BusinessListing } from '../ports/business-listing.js';
import type { HoursService } from './hours.service.js';

const MINUTE_MS = 60_000;
const MAX_WAIT_MINUTES = 60;
const FLAG = 'venue.google_hours';

export interface GoogleListingBody {
  status: 'never' | 'synced' | 'pending' | 'disabled';
  last_synced_at: string | null;
  last_error: string | null;
}

export interface GoogleListingDeps {
  pool: DbPool;
  venueId: string;
  hours: Pick<HoursService, 'hours'>;
  listing: BusinessListing;
  isEnabled: IsEnabled;
  now?: () => Date;
}

const codeOf = (error: unknown): string =>
  error instanceof Error && /^google_\d{3}$/.test(error.message) ? error.message : 'google_unreachable';

/** Keeps the hours of Google Business equal to the hours of the venue. A difference is found by comparing what was sent last. */
export function createGoogleListingService(deps: GoogleListingDeps) {
  const { pool, venueId } = deps;
  const now = deps.now ?? ((): Date => new Date());

  async function current() {
    const { weekly, upcoming_closures } = await deps.hours.hours(venueId);
    const body = googleHours(weekly, upcoming_closures);
    return { body, hash: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
  }

  async function state(): Promise<GoogleListingBody> {
    const row = await findGoogleListing(pool, venueId);
    const saved = { last_synced_at: row.syncedAt?.toISOString() ?? null, last_error: row.lastError };
    if (!(await deps.isEnabled(FLAG))) return { status: 'disabled', ...saved };
    if (row.syncedHash === (await current()).hash) return { status: 'synced', ...saved };
    return { status: row.syncedAt === null && row.failures === 0 ? 'never' : 'pending', ...saved };
  }

  async function send(): Promise<void> {
    const row = await findGoogleListing(pool, venueId);
    const { body, hash } = await current();
    try {
      await deps.listing.saveHours(body);
      const synced = { syncedHash: hash, syncedAt: now(), failures: 0, retryAt: null, lastError: null };
      await saveGoogleListing(pool, venueId, synced);
    } catch (error) {
      const waitMinutes = Math.min(2 ** row.failures, MAX_WAIT_MINUTES);
      await saveGoogleListing(pool, venueId, {
        ...row,
        failures: Math.min(row.failures + 1, 10),
        retryAt: new Date(now().getTime() + waitMinutes * MINUTE_MS),
        lastError: codeOf(error),
      });
    }
  }

  return {
    state,

    /** Sends the hours now, also when nothing changed. Answers null while the feature is off. */
    async sync(): Promise<GoogleListingBody | null> {
      if (!(await deps.isEnabled(FLAG))) return null;
      await send();
      return state();
    },

    /** Sends the hours when they differ from the last ones Google took and no wait is running. */
    async syncIfChanged(): Promise<void> {
      if (!(await deps.isEnabled(FLAG))) return;
      const row = await findGoogleListing(pool, venueId);
      if (row.retryAt !== null && row.retryAt > now()) return;
      if (row.syncedHash !== (await current()).hash) await send();
    },
  };
}

export type GoogleListingService = ReturnType<typeof createGoogleListingService>;
