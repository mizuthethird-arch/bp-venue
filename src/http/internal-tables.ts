import { AppError, type createAuth } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { TablesService } from '../application/tables.service.js';
import { refuseCookies } from './rules.js';

export interface InternalTableRouteDeps {
  service: Pick<TablesService, 'find'>;
  auth: Pick<ReturnType<typeof createAuth>, 'requireService'>;
  venueId: string;
}

/** GET /internal/venue/tables/{id} for a service with the venue.tables scope. Not routed by the gateway. */
export function registerInternalTableRoutes(app: Express, deps: InternalTableRouteDeps): void {
  app.get('/internal/venue/tables/:id', refuseCookies, deps.auth.requireService('venue.tables'), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const table = await deps.service.find(deps.venueId, String(req.params['id']));
    if (table === null) throw new AppError('not_found', 'Table not found');
    res.json(table);
  });
}
