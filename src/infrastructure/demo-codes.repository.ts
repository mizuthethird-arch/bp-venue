import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Db } from './venue-status.repository.js';

export interface DemoCode {
  id: string;
  label: string | null;
  max_uses: number | null;
  uses: number;
  expires_at: string | null;
  created_at: string;
}

export interface NewDemoCode {
  id: string;
  venueId: string;
  codeHash: Buffer;
  label: string | null;
  maxUses: number | null;
  expiresAt: Date | null;
  createdAt: Date;
}

export async function insertDemoCode(db: Db, code: NewDemoCode): Promise<void> {
  await db.query(
    `INSERT INTO demo_codes (id, venue_id, code_hash, label, max_uses, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [code.id, code.venueId, code.codeHash, code.label, code.maxUses, code.expiresAt, code.createdAt],
  );
}

/** The newest codes of the venue, without their hashes. */
export async function listDemoCodes(db: Db, venueId: string): Promise<DemoCode[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, label, max_uses, uses, expires_at, created_at FROM demo_codes
      WHERE venue_id = ? ORDER BY created_at DESC LIMIT 200`,
    [venueId],
  );
  return rows.map((row) => ({
    id: String(row['id']),
    label: row['label'],
    max_uses: row['max_uses'],
    uses: Number(row['uses']),
    expires_at: row['expires_at'] === null ? null : (row['expires_at'] as Date).toISOString(),
    created_at: (row['created_at'] as Date).toISOString(),
  }));
}

/** Counts one use in a single statement, only while the venue is in demo mode and the code is still good. */
export async function useDemoCode(db: Db, venueId: string, codeHash: Buffer, at: Date): Promise<boolean> {
  const [result] = await db.query<ResultSetHeader>(
    `UPDATE demo_codes SET uses = uses + 1
      WHERE venue_id = ? AND code_hash = ?
        AND (max_uses IS NULL OR uses < max_uses)
        AND (expires_at IS NULL OR expires_at > ?)
        AND EXISTS (SELECT 1 FROM venue_settings s WHERE s.venue_id = ? AND s.demo_mode = 1)`,
    [venueId, codeHash, at, venueId],
  );
  return result.affectedRows === 1;
}
