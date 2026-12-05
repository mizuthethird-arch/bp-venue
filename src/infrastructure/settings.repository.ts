import type { RowDataPacket } from 'mysql2/promise';
import type { Db } from './venue-status.repository.js';

/** The editable columns of venue_settings. Only these names ever reach the SQL. */
export const SETTING_COLUMNS = [
  'min_prep_minutes',
  'last_order_before_close_min',
  'slot_minutes',
  'max_orders_per_slot',
  'demo_mode',
  'accepting_orders',
  'pay_at_pickup_enabled',
  'online_payment_enabled',
  'console_sound',
  'auto_soldout_at_zero',
] as const;

const NUMBER_COLUMNS: readonly string[] = SETTING_COLUMNS.slice(0, 4);

export type SettingColumn = (typeof SETTING_COLUMNS)[number];
export type VenueSettings = Record<SettingColumn, number | boolean>;
export type SettingsChange = Partial<VenueSettings>;

/** The settings of the venue as the API answers them. With `lock` the row stays locked until the transaction ends. */
export async function readSettings(db: Db, venueId: string, lock = false): Promise<VenueSettings | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${SETTING_COLUMNS.join(', ')} FROM venue_settings WHERE venue_id = ?${lock ? ' FOR UPDATE' : ''}`,
    [venueId],
  );
  const row = rows[0];
  if (!row) return null;
  return Object.fromEntries(
    SETTING_COLUMNS.map((column) => [
      column,
      NUMBER_COLUMNS.includes(column) ? Number(row[column]) : row[column] === 1,
    ]),
  ) as VenueSettings;
}

export async function updateSettings(db: Db, venueId: string, staffId: string, change: SettingsChange): Promise<void> {
  const columns = SETTING_COLUMNS.filter((column) => change[column] !== undefined);
  await db.query(
    `UPDATE venue_settings SET ${columns.map((column) => `${column} = ?`).join(', ')}, updated_by = ? WHERE venue_id = ?`,
    [...columns.map((column) => change[column]), staffId, venueId],
  );
}
