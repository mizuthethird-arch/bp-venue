import type { RowDataPacket } from 'mysql2/promise';
import type { Db } from './venue-status.repository.js';

/** The venue columns the public site may read. */
export const PUBLIC_COLUMNS = [
  'name',
  'slug',
  'address_line',
  'postal_code',
  'city',
  'country',
  'lat',
  'lng',
  'phone_e164',
  'maps_url',
  'instagram_url',
  'facebook_url',
  'default_locale',
  'timezone',
] as const;

/** Every editable venue column. Only these names ever reach the SQL. */
export const VENUE_COLUMNS = [...PUBLIC_COLUMNS.filter((c) => c !== 'timezone'), 'legal_name', 'tax_id'] as const;

export type VenueColumn = (typeof VENUE_COLUMNS)[number];
export type VenueChange = Partial<Record<VenueColumn, string | number | null>>;
export type VenueRecord = Record<string, string | number | null>;

export interface Amenity {
  key: string;
  value_text: string | null;
}

export interface Faq {
  locale: string;
  question: string;
  answer: string;
  is_published: boolean;
}

/** The named columns of the venue, with lat and lng as numbers. With `lock` the row stays locked until the transaction ends. */
export async function readVenue(
  db: Db,
  venueId: string,
  columns: readonly string[],
  lock = false,
): Promise<VenueRecord | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${columns.join(', ')} FROM venues WHERE id = ?${lock ? ' FOR UPDATE' : ''}`,
    [venueId],
  );
  const row = rows[0];
  if (!row) return null;
  return Object.fromEntries(
    columns.map((column) => {
      const value = row[column] as string | null;
      return [column, value !== null && (column === 'lat' || column === 'lng') ? Number(value) : value];
    }),
  );
}

export async function updateVenue(db: Db, venueId: string, change: VenueChange): Promise<void> {
  const columns = VENUE_COLUMNS.filter((column) => change[column] !== undefined);
  if (columns.length === 0) return;
  await db.query(`UPDATE venues SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`, [
    ...columns.map((column) => change[column]),
    venueId,
  ]);
}

export async function listAmenities(db: Db, venueId: string): Promise<Amenity[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT `key`, value_text FROM amenities WHERE venue_id = ? ORDER BY sort',
    [venueId],
  );
  return rows.map((row) => ({ key: String(row['key']), value_text: row['value_text'] }));
}

export async function replaceAmenities(db: Db, venueId: string, amenities: Amenity[]): Promise<void> {
  await db.query('DELETE FROM amenities WHERE venue_id = ?', [venueId]);
  for (const [sort, amenity] of amenities.entries()) {
    await db.query('INSERT INTO amenities (venue_id, `key`, value_text, sort) VALUES (?, ?, ?, ?)', [
      venueId,
      amenity.key,
      amenity.value_text,
      sort,
    ]);
  }
}

export async function listFaqs(
  db: Db,
  venueId: string,
  filter: { published?: boolean; locale?: string },
): Promise<Faq[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT locale, question, answer, is_published FROM faqs
      WHERE venue_id = ? AND is_published >= ? AND locale LIKE ? ORDER BY sort`,
    [venueId, filter.published ? 1 : 0, filter.locale ?? '%'],
  );
  return rows.map((row) => ({
    locale: String(row['locale']),
    question: String(row['question']),
    answer: String(row['answer']),
    is_published: row['is_published'] === 1,
  }));
}

export async function replaceFaqs(db: Db, venueId: string, faqs: Faq[]): Promise<void> {
  await db.query('DELETE FROM faqs WHERE venue_id = ?', [venueId]);
  for (const [sort, faq] of faqs.entries()) {
    await db.query(
      `INSERT INTO faqs (id, venue_id, locale, question, answer, sort, is_published)
       VALUES (UUID(), ?, ?, ?, ?, ?, ?)`,
      [venueId, faq.locale, faq.question, faq.answer, sort, faq.is_published],
    );
  }
}
