import type { GoogleHours } from '../domain/google-hours.js';

/** Port for the public listing of the bar (WireMock in dev, Google Business Profile in prod). */
export interface BusinessListing {
  saveHours(hours: GoogleHours): Promise<void>;
}
