import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTablesService } from '../src/application/tables.service.js';
import { seedVenue } from '../src/infrastructure/seed.js';
import { startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const OTHER_VENUE = '99999999-9999-4999-8999-999999999999';
const TABLE = '44444444-4444-4444-8444-444444444444';
const INACTIVE = '55555555-5555-4555-8555-555555555555';
const THEIRS = '66666666-6666-4666-8666-666666666666';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  await seedVenue(db.pool, VENUE_ID);
  await seedVenue(db.pool, OTHER_VENUE);
});

beforeEach(async () => {
  for (const table of ['tables', 'zones']) await db.pool.query(`DELETE FROM ${table}`);
  await addTable(VENUE_ID, TABLE, '4', true);
  await addTable(VENUE_ID, INACTIVE, '5', false);
  await addTable(OTHER_VENUE, THEIRS, '4', true);
});

afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

async function addTable(venueId: string, id: string, label: string, isActive: boolean): Promise<void> {
  const zoneId = randomUUID();
  await db.pool.query("INSERT INTO zones (id, venue_id, name, sort) VALUES (?, ?, 'Terraza', 0)", [zoneId, venueId]);
  await db.pool.query(
    'INSERT INTO tables (id, venue_id, zone_id, label, seats, is_active, sort) VALUES (?, ?, ?, ?, 4, ?, 0)',
    [id, venueId, zoneId, label, isActive],
  );
}

const get = (id: string, token?: string) => {
  const call = request(testApp(identity, db.pool)).get(`/internal/venue/tables/${id}`);
  return token === undefined ? call : call.set('Authorization', `Bearer ${token}`);
};

describe('TablesService.find', () => {
  const find = (venueId: string, id: string) => createTablesService({ pool: db.pool }).find(venueId, id);

  it('gives a table of the venue with the name of its zone', async () => {
    expect(await find(VENUE_ID, TABLE)).toEqual({ id: TABLE, label: '4', zone_name: 'Terraza', is_active: true });
  });

  it('gives null for an unknown table and for one of another venue', async () => {
    expect(await find(VENUE_ID, randomUUID())).toBeNull();
    expect(await find(VENUE_ID, THEIRS)).toBeNull();
    expect(await find(OTHER_VENUE, THEIRS)).toMatchObject({ id: THEIRS });
  });
});

describe('GET /internal/venue/tables/:id', () => {
  it.each([
    [TABLE, { id: TABLE, label: '4', zone_name: 'Terraza', is_active: true }],
    [INACTIVE, { id: INACTIVE, label: '5', zone_name: 'Terraza', is_active: false }],
  ])('gives a service with venue.tables the table %s', async (id, table) => {
    const res = await get(id, await identity.service('venue.tables'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual(table);
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'venue', 'getInternalVenueTable');
  });

  it.each([randomUUID(), THEIRS, 'nope', encodeURIComponent("' OR '1'='1")])(
    'answers 404 for a table that is not of this venue: %s',
    async (id) => {
      const res = await get(id, await identity.service('venue.tables'));
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('not_found');
      expect(res.headers['cache-control']).toBe('no-store');
      expectMatchesOpenApi(res, 'venue', 'getInternalVenueTable');
    },
  );

  it('refuses no token, another scope, a staff token and a request with a cookie', async () => {
    expect((await get(TABLE)).status).toBe(401);
    expect((await get(TABLE, await identity.service('venue.rules'))).status).toBe(403);
    const staff = await identity.sign(['settings.manage']);
    expect((await get(TABLE, staff)).status).toBe(401);
    expect((await get(TABLE).set('Cookie', `__Host-bp_s_at=${staff}`)).status).toBe(403);
    expect((await get(TABLE, await identity.service('venue.tables')).set('Cookie', 'a=b')).status).toBe(403);
  });
});
