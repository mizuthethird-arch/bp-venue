import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

export type Db = DbPool | PoolConnection;

export interface SettingsRecord {
  acceptingOrders: boolean;
  demoMode: boolean;
  onlinePaymentEnabled: boolean;
}

export interface OpenPauseRecord {
  resumeAt: Date | null;
  reason: string | null;
  byName: string;
}

export interface PauseEntry {
  id: string;
  paused_at: string;
  resume_at: string | null;
  ended_at: string | null;
  reason: string | null;
  by: string;
}

export interface HoursRecord {
  opensAt: string;
  closesAt: string;
}

export interface NewPause {
  id: string;
  venueId: string;
  resumeAt: Date | null;
  reason: string | null;
  staffId: string;
  staffName: string;
  at: Date;
}

/** Reads the venue settings. With `lock` the row stays locked until the transaction ends, so two writers take turns. */
export async function findSettings(db: Db, venueId: string, lock = false): Promise<SettingsRecord | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT accepting_orders, demo_mode, online_payment_enabled FROM venue_settings WHERE venue_id = ?${lock ? ' FOR UPDATE' : ''}`,
    [venueId],
  );
  const row = rows[0];
  return row
    ? {
        acceptingOrders: row['accepting_orders'] === 1,
        demoMode: row['demo_mode'] === 1,
        onlinePaymentEnabled: row['online_payment_enabled'] === 1,
      }
    : null;
}

export async function findOpenPause(db: Db, venueId: string): Promise<OpenPauseRecord | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT resume_at, reason, paused_by_name FROM order_pauses
      WHERE venue_id = ? AND ended_at IS NULL
      ORDER BY paused_at DESC
      LIMIT 1`,
    [venueId],
  );
  const row = rows[0];
  return row ? { resumeAt: row['resume_at'], reason: row['reason'], byName: row['paused_by_name'] } : null;
}

/** The latest 50 pauses of the venue, newest first. */
export async function listPauses(db: Db, venueId: string): Promise<PauseEntry[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, paused_at, resume_at, ended_at, reason, paused_by_name FROM order_pauses
      WHERE venue_id = ? ORDER BY paused_at DESC LIMIT 50`,
    [venueId],
  );
  const iso = (value: Date | null): string | null => value?.toISOString() ?? null;
  return rows.map((row) => ({
    id: String(row['id']),
    paused_at: (row['paused_at'] as Date).toISOString(),
    resume_at: iso(row['resume_at'] as Date | null),
    ended_at: iso(row['ended_at'] as Date | null),
    reason: row['reason'],
    by: String(row['paused_by_name']),
  }));
}

/** The shifts of a weekday in order: none when closed, two when the day has a break. */
export async function findShifts(db: Db, venueId: string, weekday: number): Promise<HoursRecord[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT opens_at, closes_at, second_opens_at, second_closes_at FROM opening_hours
      WHERE venue_id = ? AND weekday = ? AND applies_to = 'venue' AND is_open = 1`,
    [venueId, weekday],
  );
  const row = rows[0];
  if (!row) return [];
  const shift = (opens: unknown, closes: unknown): HoursRecord => ({
    opensAt: String(opens).slice(0, 5),
    closesAt: String(closes).slice(0, 5),
  });
  const first = shift(row['opens_at'], row['closes_at']);
  return row['second_opens_at'] === null ? [first] : [first, shift(row['second_opens_at'], row['second_closes_at'])];
}

export async function insertPause(db: Db, pause: NewPause): Promise<void> {
  await db.query(
    `INSERT INTO order_pauses (id, venue_id, paused_at, resume_at, reason, paused_by, paused_by_name)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [pause.id, pause.venueId, pause.at, pause.resumeAt, pause.reason, pause.staffId, pause.staffName],
  );
}

/** Ends every open pause of the venue. */
export async function endOpenPauses(db: Db, venueId: string, staffId: string, at: Date): Promise<void> {
  await db.query('UPDATE order_pauses SET ended_at = ?, ended_by = ? WHERE venue_id = ? AND ended_at IS NULL', [
    at,
    staffId,
    venueId,
  ]);
}
