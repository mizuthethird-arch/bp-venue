import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedVenue } from '../src/infrastructure/seed.js';
import { CSRF, ORIGIN, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let owner: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  await seedVenue(db.pool, VENUE_ID);
  identity = await startIdentity();
  owner = await identity.sign(['settings.manage']);
});

afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

function patch(path: string, proof?: string) {
  const call = request(testApp(identity, db.pool))
    .patch(path)
    .set('Origin', ORIGIN)
    .set('X-CSRF-Token', CSRF)
    .set('Cookie', `__Host-bp_s_at=${owner}; __Host-bp_csrf=${CSRF}`);
  return proof === undefined ? call : call.set('X-Pin-Confirmation', proof);
}

describe.each([
  ['/api/v1/venue', { city: 'Vigo' }],
  ['/api/v1/venue/settings', { console_sound: false }],
])('PATCH %s needs the PIN', (path, body) => {
  it('saves with a fresh confirmation', async () => {
    expect((await patch(path, identity.proof).send(body)).status).toBe(200);
  });

  it.each([
    ['no confirmation', () => Promise.resolve(undefined)],
    ['text that is not a token', () => Promise.resolve('nope')],
    ['the access token itself', () => Promise.resolve(owner)],
    ['the confirmation of someone else', () => identity.confirm({ stf: 'someone-else' })],
    ['an expired confirmation', () => identity.confirm({}, '-1m')],
  ])('refuses %s', async (_name, proofOf) => {
    const res = await patch(path, await proofOf()).send(body);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('pin_required');
  });
});
