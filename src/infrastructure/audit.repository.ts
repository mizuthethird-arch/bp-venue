import { randomUUID } from 'node:crypto';
import type { RowDataPacket } from 'mysql2/promise';
import type { Db } from './venue-status.repository.js';

export interface AuditEntry {
  action: string;
  entity: string;
  entity_id: string;
  actor_id: string;
  data: Record<string, string>;
  request_id: string;
  created_at: string;
}

export interface NewAuditEntry extends Omit<AuditEntry, 'created_at'> {
  venue_id: string;
}

/** Stores one audit entry of a venue change, on the transaction of the change. */
export async function insertAuditEntry(db: Db, entry: NewAuditEntry): Promise<void> {
  await db.query(
    'INSERT INTO audit_entries (id, venue_id, actor_id, action, entity, entity_id, data, request_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))',
    [
      randomUUID(),
      entry.venue_id,
      entry.actor_id,
      entry.action,
      entry.entity,
      entry.entity_id,
      JSON.stringify(entry.data),
      entry.request_id,
    ],
  );
}

/** The latest audit entries of a venue, newest first. */
export async function listAuditEntries(db: Db, venueId: string, limit: number): Promise<AuditEntry[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT action, entity, entity_id, actor_id, data, request_id, created_at FROM audit_entries WHERE venue_id = ? ORDER BY created_at DESC LIMIT ?',
    [venueId, limit],
  );
  return rows.map((row) => ({
    action: row['action'],
    entity: row['entity'],
    entity_id: row['entity_id'],
    actor_id: row['actor_id'],
    data: typeof row['data'] === 'string' ? JSON.parse(row['data']) : row['data'],
    request_id: row['request_id'],
    created_at: new Date(row['created_at']).toISOString(),
  }));
}
