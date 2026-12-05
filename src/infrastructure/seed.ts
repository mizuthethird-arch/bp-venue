import type { DbPool } from '@barpraza/service-kit';

const WEEKDAY_CLOSES = '00:00:00';
const WEEKEND_CLOSES = '02:00:00';

/**
 * Creates the venue with its demo settings and weekly hours (Monday to Thursday to 00:00, Friday to
 * Sunday to 02:00, all opening at 12:00). Rows that exist are left as they are.
 */
export async function seedVenue(pool: DbPool, venueId: string): Promise<void> {
  await pool.query('INSERT IGNORE INTO venues (id, name) VALUES (?, ?)', [venueId, 'Bar Praza']);
  await pool.query('INSERT IGNORE INTO venue_settings (venue_id) VALUES (?)', [venueId]);
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    await pool.query(
      `INSERT IGNORE INTO opening_hours (id, venue_id, weekday, opens_at, closes_at)
       VALUES (UUID(), ?, ?, '12:00:00', ?)`,
      [venueId, weekday, weekday <= 4 ? WEEKDAY_CLOSES : WEEKEND_CLOSES],
    );
  }
}
