import { AppError, type createAuth } from '@barpraza/service-kit';
import type { Express, Response } from 'express';
import { z } from 'zod';
import type { VenueStatusService } from '../application/venue-status.service.js';
import { actorOf } from './actor.js';
import { requireCsrf } from './csrf.js';

export const PAUSE_VALIDATION_MESSAGE = 'duration must be 15m, 30m or rest_of_day; reason at most 200 characters';

const pauseSchema = z.object({
  duration: z.enum(['15m', '30m', 'rest_of_day']),
  reason: z.string().max(200).optional(),
});

export interface VenueRouteDeps {
  service: VenueStatusService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff'>;
  staffCookie: string;
  csrfCookie: string;
  csrfAllowedOrigins: readonly string[];
}

function noStore(res: Response): Response {
  return res.setHeader('Cache-Control', 'no-store');
}

/** Registers GET /api/v1/venue/status and POST and DELETE /api/v1/venue/pause. Writes need orders.pause and CSRF. */
export function registerVenueRoutes(app: Express, deps: VenueRouteDeps): void {
  const { service, auth, staffCookie } = deps;
  const csrf = requireCsrf({ allowedOrigins: deps.csrfAllowedOrigins, cookieName: deps.csrfCookie });
  const canPause = auth.requireStaff('orders.pause');

  app.get('/api/v1/venue/status', auth.requireStaff(), async (req, res) => {
    noStore(res).json(await service.status(actorOf(req, res, staffCookie).venueId));
  });

  app.post('/api/v1/venue/pause', canPause, csrf, async (req, res) => {
    const parsed = pauseSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError('validation_error', PAUSE_VALIDATION_MESSAGE);
    const input = { duration: parsed.data.duration, reason: parsed.data.reason || null };
    noStore(res).json(await service.pause(actorOf(req, res, staffCookie), input));
  });

  app.delete('/api/v1/venue/pause', canPause, csrf, async (req, res) => {
    noStore(res).json(await service.resume(actorOf(req, res, staffCookie)));
  });
}
