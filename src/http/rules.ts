import { AppError, type createAuth } from '@barpraza/service-kit';
import type { Express, RequestHandler } from 'express';
import type { RulesService } from '../application/rules.service.js';

export interface RulesRouteDeps {
  service: RulesService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireService'>;
  venueId: string;
}

export const refuseCookies: RequestHandler = (req, _res, next) => {
  if (req.headers.cookie !== undefined) throw new AppError('forbidden', 'Forbidden');
  next();
};

/** GET /internal/venue/rules for a service with the venue.rules scope. Not routed by the gateway. */
export function registerRulesRoutes(app: Express, deps: RulesRouteDeps): void {
  app.get('/internal/venue/rules', refuseCookies, deps.auth.requireService('venue.rules'), async (_req, res) => {
    const rules = await deps.service.rules(deps.venueId);
    if (rules === null) throw new AppError('not_found', 'The venue has no settings');
    res.setHeader('Cache-Control', 'no-store').json(rules);
  });
}
