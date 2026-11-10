import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { Db } from '../db/transaction.js';

export interface SettingsRecord {
  acceptingOrders: boolean;
  demoMode: boolean;
}

export interface OpenPauseRecord {
  resumeAt: Date | null;
  reason: string | null;
  byName: string;
}

export interface HoursRecord {
  opensAt: string;
  closesAt: string;
  isOpen: boolean;
}

interface SettingsRow extends RowDataPacket {
  accepting_orders: number;
  demo_mode: number;
}

interface PauseRow extends RowDataPacket {
  resume_at: Date | null;
  reason: string | null;
  by_name: string;
}

interface HoursRow extends RowDataPacket {
  opens_at: string;
  closes_at: string;
  is_open: number;
}

export async function findSettings(db: Db, venueId: string): Promise<SettingsRecord | null> {
  const [rows] = await db.query<SettingsRow[]>(
    'SELECT accepting_orders, demo_mode FROM venue_settings WHERE venue_id = ?',
    [venueId],
  );
  const row = rows[0];
  return row
    ? { acceptingOrders: row.accepting_orders === 1, demoMode: row.demo_mode === 1 }
    : null;
}

export async function findOpenPause(db: Db, venueId: string): Promise<OpenPauseRecord | null> {
  const [rows] = await db.query<PauseRow[]>(
    `SELECT p.resume_at, p.reason, sm.display_name AS by_name
       FROM venue_order_pauses p
       JOIN identity_staff_members sm ON sm.id = p.paused_by
      WHERE p.venue_id = ? AND p.ended_at IS NULL
      ORDER BY p.paused_at DESC
      LIMIT 1`,
    [venueId],
  );
  const row = rows[0];
  return row ? { resumeAt: row.resume_at, reason: row.reason, byName: row.by_name } : null;
}

export async function findHours(
  db: Db,
  venueId: string,
  weekday: number,
): Promise<HoursRecord | null> {
  const [rows] = await db.query<HoursRow[]>(
    `SELECT opens_at, closes_at, is_open FROM venue_opening_hours
      WHERE venue_id = ? AND weekday = ? AND applies_to = 'venue'`,
    [venueId, weekday],
  );
  const row = rows[0];
  return row
    ? {
        opensAt: row.opens_at.slice(0, 5),
        closesAt: row.closes_at.slice(0, 5),
        isOpen: row.is_open === 1,
      }
    : null;
}

export async function insertPause(
  db: Db,
  pause: {
    id: string;
    venueId: string;
    resumeAt: Date | null;
    reason: string | null;
    staffId: string;
    at: Date;
  },
): Promise<void> {
  await db.execute(
    `INSERT INTO venue_order_pauses (id, venue_id, paused_at, resume_at, reason, paused_by)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [pause.id, pause.venueId, pause.at, pause.resumeAt, pause.reason, pause.staffId],
  );
}

/** Ends every open pause of the venue. */
export async function endOpenPauses(
  db: Db,
  venueId: string,
  staffId: string,
  at: Date,
): Promise<void> {
  await db.execute<ResultSetHeader>(
    `UPDATE venue_order_pauses SET ended_at = ?, ended_by = ?
      WHERE venue_id = ? AND ended_at IS NULL`,
    [at, staffId, venueId],
  );
}
