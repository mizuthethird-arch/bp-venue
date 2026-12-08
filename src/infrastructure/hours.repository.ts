import type { RowDataPacket } from 'mysql2/promise';
import type { DayHours } from '../domain/hours.js';
import type { Db } from './venue-status.repository.js';

export interface Closure {
  id: string;
  date: string;
  closedAllDay: boolean;
  opensAt: string | null;
  closesAt: string | null;
  note: string | null;
}

function time(value: unknown): string | null {
  return typeof value === 'string' ? value.slice(0, 5) : null;
}

function toDay(row: RowDataPacket): DayHours {
  return {
    weekday: Number(row['weekday']),
    opensAt: time(row['opens_at']),
    closesAt: time(row['closes_at']),
    isOpen: row['is_open'] === 1,
    secondOpensAt: time(row['second_opens_at']),
    secondClosesAt: time(row['second_closes_at']),
  };
}

function toClosure(row: RowDataPacket): Closure {
  return {
    id: String(row['id']),
    date: String(row['date']),
    closedAllDay: row['closed_all_day'] === 1,
    opensAt: time(row['opens_at']),
    closesAt: time(row['closes_at']),
    note: row['note'],
  };
}

/** The weekly hours of the venue, Monday first. With `lock` the rows stay locked until the transaction ends. */
export async function listWeek(db: Db, venueId: string, lock = false): Promise<DayHours[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT weekday, opens_at, closes_at, is_open, second_opens_at, second_closes_at FROM opening_hours
      WHERE venue_id = ? AND applies_to = 'venue' ORDER BY weekday${lock ? ' FOR UPDATE' : ''}`,
    [venueId],
  );
  return rows.map(toDay);
}

export async function saveDay(db: Db, venueId: string, day: DayHours): Promise<void> {
  await db.query(
    `INSERT INTO opening_hours
       (id, venue_id, weekday, opens_at, closes_at, is_open, second_opens_at, second_closes_at)
     VALUES (UUID(), ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE opens_at = VALUES(opens_at), closes_at = VALUES(closes_at), is_open = VALUES(is_open),
       second_opens_at = VALUES(second_opens_at), second_closes_at = VALUES(second_closes_at)`,
    [venueId, day.weekday, day.opensAt, day.closesAt, day.isOpen, day.secondOpensAt, day.secondClosesAt],
  );
}

export async function listClosures(db: Db, venueId: string, from: string): Promise<Closure[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT * FROM special_closures WHERE venue_id = ? AND date >= ? ORDER BY date LIMIT 200',
    [venueId, from],
  );
  return rows.map(toClosure);
}

export async function findClosureByDate(db: Db, venueId: string, date: string): Promise<Closure | null> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT * FROM special_closures WHERE venue_id = ? AND date = ?', [
    venueId,
    date,
  ]);
  return rows[0] ? toClosure(rows[0]) : null;
}

export async function findClosureById(db: Db, venueId: string, id: string): Promise<Closure | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT * FROM special_closures WHERE venue_id = ? AND id = ? FOR UPDATE',
    [venueId, id],
  );
  return rows[0] ? toClosure(rows[0]) : null;
}

export async function insertClosure(db: Db, venueId: string, staffId: string, closure: Closure): Promise<void> {
  await db.query(
    `INSERT INTO special_closures (id, venue_id, date, closed_all_day, opens_at, closes_at, note, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [closure.id, venueId, closure.date, closure.closedAllDay, closure.opensAt, closure.closesAt, closure.note, staffId],
  );
}

export async function deleteClosure(db: Db, id: string): Promise<void> {
  await db.query('DELETE FROM special_closures WHERE id = ?', [id]);
}
