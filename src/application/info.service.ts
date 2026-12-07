import { withTransaction, type DbPool } from '@barpraza/service-kit';
import {
  listAmenities,
  listFaqs,
  PUBLIC_COLUMNS,
  readVenue,
  replaceAmenities,
  replaceFaqs,
  updateVenue,
  VENUE_COLUMNS,
  type Amenity,
  type Faq,
  type VenueChange,
} from '../infrastructure/info.repository.js';
import type { Db } from '../infrastructure/venue-status.repository.js';
import { audit, beforeAndAfter, type Actor } from './events.js';

export type VenueBody = Record<string, string | number | null | Amenity[]>;
export type VenueUpdate = VenueChange & { amenities?: Amenity[] };

export interface InfoService {
  /** What anyone may read: never the tax id or the legal name. */
  publicInfo(venueId: string): Promise<VenueBody | null>;
  /** Every field, for those who may change them. */
  profile(venueId: string): Promise<VenueBody | null>;
  change(actor: Actor, update: VenueUpdate): Promise<VenueBody | null>;
  faqs(venueId: string, filter: { published?: boolean; locale?: string }): Promise<Faq[]>;
  replaceFaqs(actor: Actor, faqs: Faq[]): Promise<Faq[]>;
}

async function load(db: Db, venueId: string, columns: readonly string[]): Promise<VenueBody | null> {
  const venue = await readVenue(db, venueId, columns);
  return venue === null ? null : { ...venue, amenities: await listAmenities(db, venueId) };
}

const ADMIN_COLUMNS = [...VENUE_COLUMNS, 'timezone'];

/** Bar data, amenities and FAQ. Each change is audited with its values before and after. */
export function createInfoService(deps: { pool: DbPool }): InfoService {
  const { pool } = deps;

  return {
    publicInfo(venueId) {
      return load(pool, venueId, PUBLIC_COLUMNS);
    },

    profile(venueId) {
      return load(pool, venueId, ADMIN_COLUMNS);
    },

    change(actor, update) {
      return withTransaction(pool, async (tx) => {
        if ((await readVenue(tx, actor.venueId, ['id'], true)) === null) return null;
        const before = await load(tx, actor.venueId, ADMIN_COLUMNS);
        const { amenities, ...columns } = update;
        await updateVenue(tx, actor.venueId, columns);
        if (amenities) await replaceAmenities(tx, actor.venueId, amenities);
        const after = await load(tx, actor.venueId, ADMIN_COLUMNS);
        const pick = (body: VenueBody | null) =>
          Object.fromEntries(Object.keys(update).map((key) => [key, body?.[key]]));
        await audit(tx, actor, 'venue.info_changed', beforeAndAfter(pick(before), pick(after)));
        return after;
      });
    },

    faqs(venueId, filter) {
      return listFaqs(pool, venueId, filter);
    },

    replaceFaqs(actor, faqs) {
      return withTransaction(pool, async (tx) => {
        const before = await listFaqs(tx, actor.venueId, {});
        await replaceFaqs(tx, actor.venueId, faqs);
        await audit(tx, actor, 'venue.faqs_changed', beforeAndAfter(before, faqs));
        return faqs;
      });
    },
  };
}
