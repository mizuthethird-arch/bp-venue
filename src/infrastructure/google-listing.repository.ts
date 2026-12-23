import type { RowDataPacket } from 'mysql2/promise';
import type { Db } from './venue-status.repository.js';

export interface GoogleListingRow {
  syncedHash: string | null;
  syncedAt: Date | null;
  failures: number;
  retryAt: Date | null;
  lastError: string | null;
}

const EMPTY: GoogleListingRow = { syncedHash: null, syncedAt: null, failures: 0, retryAt: null, lastError: null };

export async function findGoogleListing(db: Db, venueId: string): Promise<GoogleListingRow> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT * FROM google_listings WHERE venue_id = ?', [venueId]);
  const row = rows[0];
  if (!row) return EMPTY;
  return {
    syncedHash: row['synced_hash'],
    syncedAt: row['synced_at'],
    failures: row['failures'],
    retryAt: row['retry_at'],
    lastError: row['last_error'],
  };
}

export async function saveGoogleListing(db: Db, venueId: string, listing: GoogleListingRow): Promise<void> {
  await db.query(
    `REPLACE INTO google_listings (venue_id, synced_hash, synced_at, failures, retry_at, last_error)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [venueId, listing.syncedHash, listing.syncedAt, listing.failures, listing.retryAt, listing.lastError],
  );
}
