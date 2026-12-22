import type { RowDataPacket } from 'mysql2/promise';
import type { Db } from './venue-status.repository.js';

export interface Table {
  id: string;
  label: string;
  seats: number | null;
  is_active: boolean;
}

export interface Zone {
  id: string;
  name: string;
  tables: Table[];
}

/** The zones of the venue in order, each with its tables. */
export async function listZones(db: Db, venueId: string): Promise<Zone[]> {
  const [zones] = await db.query<RowDataPacket[]>('SELECT id, name FROM zones WHERE venue_id = ? ORDER BY sort', [
    venueId,
  ]);
  const [tables] = await db.query<RowDataPacket[]>(
    'SELECT id, zone_id, label, seats, is_active FROM tables WHERE venue_id = ? ORDER BY sort',
    [venueId],
  );
  return zones.map((zone) => ({
    id: String(zone['id']),
    name: String(zone['name']),
    tables: tables
      .filter((table) => table['zone_id'] === zone['id'])
      .map((table) => ({
        id: String(table['id']),
        label: String(table['label']),
        seats: table['seats'],
        is_active: table['is_active'] === 1,
      })),
  }));
}

export interface TableInZone {
  id: string;
  label: string;
  zone_name: string;
  is_active: boolean;
}

export async function findTable(db: Db, venueId: string, id: string): Promise<TableInZone | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT t.id, t.label, z.name AS zone_name, t.is_active
       FROM tables t JOIN zones z ON z.id = t.zone_id
      WHERE t.venue_id = ? AND t.id = ?`,
    [venueId, id],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    id: String(row['id']),
    label: String(row['label']),
    zone_name: String(row['zone_name']),
    is_active: row['is_active'] === 1,
  };
}

/** Writes the whole floor. Zones and tables that are not given are removed. */
export async function replaceZones(db: Db, venueId: string, zones: Zone[]): Promise<void> {
  await db.query('DELETE FROM tables WHERE venue_id = ?', [venueId]);
  await db.query('DELETE FROM zones WHERE venue_id = ?', [venueId]);
  for (const [zoneSort, zone] of zones.entries()) {
    await db.query('INSERT INTO zones (id, venue_id, name, sort) VALUES (?, ?, ?, ?)', [
      zone.id,
      venueId,
      zone.name,
      zoneSort,
    ]);
    for (const [sort, table] of zone.tables.entries()) {
      await db.query(
        `INSERT INTO tables (id, venue_id, zone_id, label, seats, is_active, sort) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [table.id, venueId, zone.id, table.label, table.seats, table.is_active, sort],
      );
    }
  }
}
