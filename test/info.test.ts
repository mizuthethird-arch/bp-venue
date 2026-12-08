import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDemoCodesService } from '../src/application/demo-codes.service.js';
import { seedVenue } from '../src/infrastructure/seed.js';
import { CSRF, ORIGIN, STAFF_ID, startIdentity, testApp, VENUE_ID, type Identity } from './helpers.js';

const VENUE = '/api/v1/venue';
const FAQS = '/api/v1/venue/faqs';
const TABLES = '/api/v1/tables';
const CODES = '/api/v1/demo-codes';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let owner: string;
let floor: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  owner = await identity.sign(['settings.manage', 'content.manage', 'orders.view']);
  floor = await identity.sign([]);
});

beforeEach(async () => {
  for (const table of ['demo_codes', 'tables', 'zones', 'faqs', 'amenities', 'venue_settings', 'outbox']) {
    await db.pool.query(`DELETE FROM ${table}`);
  }
  await seedVenue(db.pool, VENUE_ID);
});

afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

const anonymous = (path: string) => request(testApp(identity, db.pool)).get(path);

function call(method: 'get' | 'put' | 'post' | 'patch', path: string, access: string) {
  const agent = request(testApp(identity, db.pool));
  return agent[method](path)
    .set('Origin', ORIGIN)
    .set('X-CSRF-Token', CSRF)
    .set('X-Pin-Confirmation', identity.proof)
    .set('Cookie', `__Host-bp_s_at=${access}; __Host-bp_csrf=${CSRF}`);
}

async function audits(): Promise<{ action: string; data: { before: string; after: string } }[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>("SELECT payload FROM outbox WHERE type = 'audit.entry'");
  return rows.map(
    (row) => (row['payload'] as { data: { action: string; data: { before: string; after: string } } }).data,
  );
}

describe('GET and PATCH /api/v1/venue', () => {
  const data = {
    address_line: 'Praza Maior 1',
    postal_code: '27001',
    city: 'Lugo',
    lat: 43.012,
    lng: -7.556,
    phone_e164: '+34600111222',
    maps_url: 'https://maps.example.com/bar',
    instagram_url: 'https://instagram.com/barpraza',
    facebook_url: 'https://facebook.com/barpraza',
    legal_name: 'Bar Praza SL',
    tax_id: 'B12345678',
    amenities: [
      { key: 'terrace', value_text: 'Sí' },
      { key: 'wifi', value_text: null },
    ],
  };

  it('answers the public data without a session, never the tax id or the legal name', async () => {
    const changed = await call('patch', VENUE, owner).send(data);
    expect(changed.status).toBe(200);
    expectMatchesOpenApi(changed, 'venue', 'patchVenue');
    expect(changed.body).toMatchObject({ tax_id: 'B12345678', lat: 43.012, amenities: data.amenities });

    const res = await anonymous(VENUE);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'venue', 'getVenue');
    expect(res.body).toMatchObject({ name: 'Bar Praza', city: 'Lugo', lng: -7.556, timezone: 'Europe/Madrid' });
    expect(res.body.amenities).toEqual(data.amenities);
    expect(res.text).not.toContain('B12345678');
    expect(res.text).not.toContain('Bar Praza SL');
    expect(Object.keys(res.body)).not.toContain('tax_id');
  });

  it('answers every field to someone with settings.manage', async () => {
    await call('patch', VENUE, owner).send(data);
    const res = await call('get', `${VENUE}/profile`, owner);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'venue', 'getVenueProfile');
    expect(res.body).toMatchObject({ ...data, timezone: 'Europe/Madrid' });
  });

  it('keeps the profile from anyone without settings.manage', async () => {
    expect((await call('get', `${VENUE}/profile`, floor)).status).toBe(403);
    expect((await anonymous(`${VENUE}/profile`)).status).toBe(401);
  });

  it('answers 404 for the profile of a venue that does not exist', async () => {
    const other = await identity.sign(['settings.manage'], {
      stf: STAFF_ID,
      venue_id: '99999999-9999-4999-8999-999999999999',
    });
    expect((await call('get', `${VENUE}/profile`, other)).status).toBe(404);
  });

  it('audits the changed values before and after', async () => {
    await call('patch', VENUE, owner).send({ city: 'Ourense' });
    await call('patch', VENUE, owner).send({ city: 'Vigo' });
    const entry = (await audits()).find((item) => item.data.after.includes('Vigo'));
    expect(entry?.action).toBe('venue.info_changed');
    expect(entry?.data.before).toBe('{"city":"Ourense"}');
  });

  it('changes only the amenities when only they are sent', async () => {
    const res = await call('patch', VENUE, owner).send({ amenities: [] });
    expect(res.status).toBe(200);
    expect(res.body.amenities).toEqual([]);
  });

  it.each([
    {},
    { maps_url: 'javascript:alert(1)' },
    { instagram_url: 'http://instagram.com/x' },
    { facebook_url: 'http://facebook.com/x' },
    { phone_e164: '600 111 222' },
    { lat: 91 },
    { timezone: 'UTC' },
    { 'name = 1, tax_id': 'x' },
    {
      amenities: [
        { key: 'a', value_text: null },
        { key: 'a', value_text: null },
      ],
    },
  ])('answers 422 for %o', async (body) => {
    const res = await call('patch', VENUE, owner).send(body);
    expect(res.status).toBe(422);
    expectMatchesOpenApi(res, 'venue', 'patchVenue');
  });

  it('needs settings.manage', async () => {
    expect((await call('patch', VENUE, floor).send({ city: 'x' })).status).toBe(403);
  });

  it('answers 404 when the venue does not exist', async () => {
    const stranger = await identity.sign(['settings.manage'], { stf: STAFF_ID, venue_id: 'other' });
    expect((await call('patch', VENUE, stranger).send({ city: 'x' })).status).toBe(404);
    await db.pool.query('RENAME TABLE venues TO venues_away');
    await db.pool.query('CREATE TABLE venues LIKE venues_away');
    const res = await anonymous(VENUE);
    await db.pool.query('DROP TABLE venues');
    await db.pool.query('RENAME TABLE venues_away TO venues');
    expect(res.status).toBe(404);
  });
});

describe('FAQ', () => {
  const faqs = [
    { locale: 'es', question: '¿Hay terraza?', answer: '<b>Sí</b>', is_published: true },
    { locale: 'gl', question: 'Hai terraza?', answer: 'Si', is_published: true },
    { locale: 'es', question: 'Borrador', answer: 'x', is_published: false },
  ];

  it('replaces the list and shows only published questions to the public, by locale', async () => {
    const saved = await call('put', FAQS, owner).send({ faqs });
    expectMatchesOpenApi(saved, 'venue', 'putVenueFaqs');
    expect(saved.body.faqs).toHaveLength(3);
    const all = await anonymous(FAQS);
    expectMatchesOpenApi(all, 'venue', 'getVenueFaqs');
    expect(all.body.faqs).toEqual([faqs[0], faqs[1]]);
    expect((await anonymous(`${FAQS}?locale=gl`)).body.faqs).toEqual([faqs[1]]);
    expect((await audits()).map((entry) => entry.action)).toEqual(['venue.faqs_changed']);
  });

  it('answers 422 for an unknown locale or a bad list', async () => {
    expect((await anonymous(`${FAQS}?locale=%25`)).status).toBe(422);
    const res = await call('put', FAQS, owner).send({ faqs: [{ ...faqs[0], question: '' }] });
    expect(res.status).toBe(422);
  });

  it('needs content.manage', async () => {
    expect((await call('put', FAQS, floor).send({ faqs: [] })).status).toBe(403);
  });
});

describe('zones and tables', () => {
  const plan = { zones: [{ name: 'Terraza', tables: [{ label: 'T1', seats: 4 }, { label: 'T2' }] }] };

  it('creates the floor, keeps the ids sent back and removes what is left out', async () => {
    const first = await call('put', TABLES, owner).send(plan);
    expect(first.status).toBe(200);
    expectMatchesOpenApi(first, 'venue', 'putTables');
    const [zone] = first.body.zones;
    expect(zone.tables[1]).toMatchObject({ label: 'T2', seats: null, is_active: true });

    const kept = { zones: [{ id: zone.id, name: 'Fóra', tables: [zone.tables[0]] }] };
    await call('put', TABLES, owner).send(kept);
    const read = await call('get', TABLES, owner);
    expectMatchesOpenApi(read, 'venue', 'getTables');
    expect(read.body).toEqual(kept);
  });

  it.each([
    ['a repeated label', { zones: [{ name: 'A', tables: [{ label: 'a' }, { label: 'A' }] }] }],
    ['an unknown zone id', { zones: [{ id: 'nope', name: 'A', tables: [] }] }],
    ['an unknown table id', { zones: [{ name: 'A', tables: [{ id: 'nope', label: '1' }] }] }],
    ['no name', { zones: [{ name: '', tables: [] }] }],
  ])('answers 422 for %s', async (_case, body) => {
    const res = await call('put', TABLES, owner).send(body);
    expect(res.status).toBe(422);
    expectMatchesOpenApi(res, 'venue', 'putTables');
  });

  it('needs orders.view to read and settings.manage to write', async () => {
    expect((await call('get', TABLES, floor)).status).toBe(403);
    expect((await call('put', TABLES, floor).send(plan)).status).toBe(403);
  });
});

describe('demo codes', () => {
  const codes = () => createDemoCodesService({ pool: db.pool });

  it('shows a code once and stores only its hash', async () => {
    const res = await call('post', CODES, owner).send({ label: 'Feira', max_uses: 2 });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expectMatchesOpenApi(res, 'venue', 'postDemoCodes');
    const code = String(res.body.code);
    expect(code).toMatch(/^[0-9A-F]{12}$/);

    const list = await call('get', CODES, owner);
    expectMatchesOpenApi(list, 'venue', 'getDemoCodes');
    expect(list.body.codes[0]).toMatchObject({ label: 'Feira', max_uses: 2, uses: 0 });
    expect(list.text).not.toContain(code);
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT code_hash FROM demo_codes');
    expect((rows[0]?.['code_hash'] as Buffer).length).toBe(32);
    const [outbox] = await db.pool.query<RowDataPacket[]>('SELECT payload FROM outbox');
    expect(JSON.stringify(outbox)).not.toContain(code);
  });

  it('accepts a code only in demo mode and only up to its uses, also at the same time', async () => {
    const { code } = (await call('post', CODES, owner).send({ max_uses: 2 })).body;
    await db.pool.query('UPDATE venue_settings SET demo_mode = 0');
    expect(await codes().redeem(VENUE_ID, code)).toBe(false);
    await db.pool.query('UPDATE venue_settings SET demo_mode = 1');
    const tries = await Promise.all([1, 2, 3].map(() => codes().redeem(VENUE_ID, ` ${String(code).toLowerCase()} `)));
    expect(tries.filter(Boolean)).toHaveLength(2);
  });

  it('refuses an unknown or expired code', async () => {
    const expires = new Date(Date.now() + 60_000).toISOString();
    const res = await call('post', CODES, owner).send({ expires_at: expires });
    expect(res.body.expires_at).toBe(expires);
    expect((await call('get', CODES, owner)).body.codes[0].expires_at).toBe(expires);
    const later = createDemoCodesService({ pool: db.pool, now: () => new Date(Date.now() + 120_000) });
    expect(await later.redeem(VENUE_ID, res.body.code)).toBe(false);
    expect(await codes().redeem(VENUE_ID, 'NOPE')).toBe(false);
    expect(await codes().redeem(VENUE_ID, res.body.code)).toBe(true);
  });

  it.each([{ max_uses: 0 }, { expires_at: '2020-01-01T00:00:00Z' }, { label: 'x'.repeat(41) }, { code: 'MINE' }])(
    'answers 422 for %o',
    async (body) => {
      expect((await call('post', CODES, owner).send(body)).status).toBe(422);
    },
  );

  it('needs settings.manage', async () => {
    expect((await call('get', CODES, floor)).status).toBe(403);
    expect((await call('post', CODES, floor).send({})).status).toBe(403);
  });
});
