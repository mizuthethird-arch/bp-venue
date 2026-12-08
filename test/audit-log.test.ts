import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedVenue } from '../src/infrastructure/seed.js';
import { CSRF, ORIGIN, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const AUDIT = '/api/v1/venue/audit';
const SETTINGS = '/api/v1/venue/settings';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let owner: string;
let floor: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  owner = await identity.sign(['settings.manage']);
  floor = await identity.sign([]);
});

beforeEach(async () => {
  for (const table of ['audit_entries', 'venue_settings', 'outbox']) await db.pool.query(`DELETE FROM ${table}`);
  await seedVenue(db.pool, VENUE_ID);
});

afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

function call(method: 'get' | 'patch', path: string, access: string) {
  const agent = request(testApp(identity, db.pool));
  return agent[method](path)
    .set('Origin', ORIGIN)
    .set('X-CSRF-Token', CSRF)
    .set('X-Pin-Confirmation', identity.proof)
    .set('Cookie', `__Host-bp_s_at=${access}; __Host-bp_csrf=${CSRF}`);
}

describe('GET /api/v1/venue/audit', () => {
  it('lists the changes newest first, with who, what, before and after', async () => {
    await call('patch', SETTINGS, owner).send({ console_sound: false });
    await call('patch', SETTINGS, owner).send({ auto_soldout_at_zero: false });

    const res = await call('get', AUDIT, owner);
    expect(res.status).toBe(200);
    expect(res.body.entries).toHaveLength(2);
    expect(res.body.entries[0]).toMatchObject({
      action: 'venue.settings_changed',
      entity: 'venue',
      entity_id: VENUE_ID,
      data: { before: '{"auto_soldout_at_zero":true}', after: '{"auto_soldout_at_zero":false}' },
    });
    expect(res.body.entries[0].actor_id).toEqual(expect.any(String));
    expect(res.body.entries[0].created_at).toEqual(expect.any(String));
  });

  it('answers the latest entries up to the limit', async () => {
    await call('patch', SETTINGS, owner).send({ console_sound: false });
    await call('patch', SETTINGS, owner).send({ auto_soldout_at_zero: false });
    const res = await call('get', `${AUDIT}?limit=1`, owner);
    expect(res.body.entries).toHaveLength(1);
    expect(res.body.entries[0].data.after).toBe('{"auto_soldout_at_zero":false}');
  });

  it('answers an empty list when nothing changed', async () => {
    const res = await call('get', AUDIT, owner);
    expect(res.status).toBe(200);
    expect(res.body.entries).toEqual([]);
  });

  it.each(['0', '101', 'many'])('answers 422 for limit %s', async (limit) => {
    expect((await call('get', `${AUDIT}?limit=${limit}`, owner)).status).toBe(422);
  });

  it('needs settings.manage', async () => {
    expect((await call('get', AUDIT, floor)).status).toBe(403);
  });
});
