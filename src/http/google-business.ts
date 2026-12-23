import type { Express } from 'express';
import type { GoogleListingService } from '../application/google-listing.service.js';
import { refuse } from './body.js';
import type { Guards } from './guards.js';

/** Registers the state of the Google listing and the button that sends the hours now. Both need integrations.manage. */
export function registerGoogleBusinessRoutes(app: Express, service: GoogleListingService, guards: Guards): void {
  const canManage = guards.staff('integrations.manage');

  app.get('/api/v1/integrations/google-business', canManage, async (_req, res) => {
    res.json(await service.state());
  });

  app.post('/api/v1/integrations/google-business/sync', canManage, guards.csrf, async (_req, res) => {
    const state = await service.sync();
    if (state === null) return refuse(res, 409, 'feature_disabled', 'The Google hours are turned off');
    res.json(state);
  });
}
