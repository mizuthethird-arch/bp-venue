import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedVenue } from '../src/infrastructure/seed.js';
import { STAFF_ID, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const PAUSES = '/api/v1/venue/pauses';
const ALL_FAQS = '/api/v1/venue/faqs/all';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
});

beforeEach(async () => {
  for (const table of ['order_pauses', 'faqs']) await db.pool.query(`DELETE FROM ${table}`);
  await seedVenue(db.pool, VENUE_ID);
  await db.pool.query('DELETE FROM faqs');
});

afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

async function get(path: string, permissions: string[]) {
  const access = await identity.sign(permissions);
  return request(testApp(identity, db.pool)).get(path).set('Cookie', `__Host-bp_s_at=${access}`);
}

async function addPause(id: string, pausedAt: string, resumeAt: string | null, endedAt: string | null) {
  await db.pool.query(
    `INSERT INTO order_pauses (id, venue_id, paused_at, resume_at, reason, paused_by, paused_by_name, ended_at)
     VALUES (?, ?, ?, ?, ?, ?, 'Ana', ?)`,
    [id, VENUE_ID, new Date(pausedAt), resumeAt && new Date(resumeAt), id, STAFF_ID, endedAt && new Date(endedAt)],
  );
}

describe('GET /api/v1/venue/pauses', () => {
  it('lists the pauses newest first and never caches them', async () => {
    await addPause('old', '2026-12-01T10:00:00Z', '2026-12-01T10:15:00Z', '2026-12-01T10:05:00Z');
    await addPause('new', '2026-12-02T10:00:00Z', null, null);

    const response = await get(PAUSES, ['hours.manage']);

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({
      pauses: [
        { id: 'new', paused_at: '2026-12-02T10:00:00.000Z', resume_at: null, ended_at: null, reason: 'new', by: 'Ana' },
        {
          id: 'old',
          paused_at: '2026-12-01T10:00:00.000Z',
          resume_at: '2026-12-01T10:15:00.000Z',
          ended_at: '2026-12-01T10:05:00.000Z',
          reason: 'old',
          by: 'Ana',
        },
      ],
    });
  });

  it('stops at 50', async () => {
    for (let index = 0; index < 51; index += 1) {
      await addPause(`p${String(index)}`, new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(), null, null);
    }

    const response = await get(PAUSES, ['hours.manage']);

    expect(response.body.pauses).toHaveLength(50);
    expect(response.body.pauses[0].id).toBe('p50');
  });

  it('needs hours.manage', async () => {
    expect((await get(PAUSES, ['orders.pause'])).status).toBe(403);
    expect((await request(testApp(identity, db.pool)).get(PAUSES)).status).toBe(401);
  });
});

describe('GET /api/v1/venue/faqs/all', () => {
  it('includes the drafts the public list hides', async () => {
    await db.pool.query(
      `INSERT INTO faqs (id, venue_id, locale, question, answer, sort, is_published)
       VALUES (UUID(), ?, 'gl', 'Borrador', 'Non', 0, 0)`,
      [VENUE_ID],
    );

    const response = await get(ALL_FAQS, ['content.manage']);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      faqs: [{ locale: 'gl', question: 'Borrador', answer: 'Non', is_published: false }],
    });
  });

  it('needs content.manage', async () => {
    expect((await get(ALL_FAQS, ['hours.manage'])).status).toBe(403);
    expect((await request(testApp(identity, db.pool)).get(ALL_FAQS)).status).toBe(401);
  });
});
