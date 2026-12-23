import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGoogleBusiness } from '../../src/adapters/google-business.js';
import { startWiremock, type Wiremock } from '../wiremock.js';

let wiremock: Wiremock;
beforeAll(async () => {
  wiremock = await startWiremock('google-business');
});
afterAll(() => wiremock.stop());

const hours = {
  regularHours: {
    periods: [{ openDay: 'FRIDAY', openTime: { hours: 12 }, closeDay: 'SATURDAY', closeTime: { hours: 2 } }],
  },
  specialHours: { specialHourPeriods: [{ startDate: { year: 2026, month: 12, day: 25 }, closed: true }] },
};
const google = (token: string) =>
  createGoogleBusiness({ url: `${wiremock.url}/v1/locations/dev`, token }).saveHours(
    hours as Parameters<ReturnType<typeof createGoogleBusiness>['saveHours']>[0],
  );

describe('Google Business Information API', () => {
  it('takes the weekly hours and the closures of the location', async () => {
    await google('dev-token');
    const { body, headers } = await wiremock.lastRequest();
    expect(JSON.parse(body)).toEqual(hours);
    expect(headers['authorization']).toBe('Bearer dev-token');
  });

  it('rejects with its status when the quota is used up', async () => {
    await expect(google('error-case')).rejects.toThrow('google_429');
  });
});
