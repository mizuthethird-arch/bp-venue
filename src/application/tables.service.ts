import { randomUUID } from 'node:crypto';
import { withTransaction, type DbPool } from '@barpraza/service-kit';
import {
  findTable,
  listZones,
  replaceZones,
  type Table,
  type TableInZone,
  type Zone,
} from '../infrastructure/tables.repository.js';
import { audit, beforeAndAfter, type Actor } from './events.js';

export type NewTable = Omit<Table, 'id'> & { id?: string | undefined };
export type NewZone = { id?: string | undefined; name: string; tables: NewTable[] };

export interface TablesService {
  zones(venueId: string): Promise<Zone[]>;
  /** One table of the venue with the name of its zone, also when it is not in use. */
  find(venueId: string, id: string): Promise<TableInZone | null>;
  /** Replaces the floor. Answers null when an id is not one of this venue or appears twice. */
  replace(actor: Actor, zones: NewZone[]): Promise<Zone[] | null>;
}

function areOwn(sent: (string | undefined)[], known: string[]): boolean {
  const ids = sent.filter((id): id is string => id !== undefined);
  return new Set(ids).size === ids.length && ids.every((id) => known.includes(id));
}

/** Zones and tables. Ids sent back are kept, so orders can keep pointing at a table. */
export function createTablesService(deps: { pool: DbPool }): TablesService {
  const { pool } = deps;

  return {
    zones(venueId) {
      return listZones(pool, venueId);
    },

    find(venueId, id) {
      return findTable(pool, venueId, id);
    },

    replace(actor, zones) {
      return withTransaction(pool, async (tx) => {
        const before = await listZones(tx, actor.venueId);
        const zoneIds = zones.map((zone) => zone.id);
        const tableIds = zones.flatMap((zone) => zone.tables.map((table) => table.id));
        const knownTables = before.flatMap((zone) => zone.tables.map((table) => table.id));
        if (
          !areOwn(
            zoneIds,
            before.map((zone) => zone.id),
          ) ||
          !areOwn(tableIds, knownTables)
        )
          return null;
        const after: Zone[] = zones.map((zone) => ({
          id: zone.id ?? randomUUID(),
          name: zone.name,
          tables: zone.tables.map((table) => ({ ...table, id: table.id ?? randomUUID() })),
        }));
        await replaceZones(tx, actor.venueId, after);
        await audit(tx, actor, 'venue.tables_changed', beforeAndAfter(before, after));
        return after;
      });
    },
  };
}
