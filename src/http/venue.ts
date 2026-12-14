import { AppError } from '@barpraza/service-kit';
import type { Express } from 'express';
import { z } from 'zod';
import type { VenueStatusService } from '../application/venue-status.service.js';
import { actorOf } from './actor.js';
import type { Guards } from './guards.js';

export const PAUSE_VALIDATION_MESSAGE = 'duration must be 15m, 30m or rest_of_day; reason at most 200 characters';

const pauseSchema = z.object({
  duration: z.enum(['15m', '30m', 'rest_of_day']),
  reason: z.string().max(200).optional(),
});

/** Registers GET /api/v1/venue/status and GET /api/v1/venue/pauses (hours.manage) and POST and DELETE /api/v1/venue/pause. Writes need orders.pause and CSRF. */
export function registerVenueRoutes(app: Express, service: VenueStatusService, guards: Guards, venueId: string): void {
  const { staffCookie } = guards;
  const canPause = guards.staff('orders.pause');

  app.get('/api/v1/venue/status', guards.staff(), async (req, res) => {
    res.json(await service.status(actorOf(req, res, staffCookie).venueId));
  });

  app.get('/api/v1/venue/public-status', async (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=10');
    res.json(await service.publicStatus(venueId));
  });

  app.get('/api/v1/venue/pauses', guards.staff('hours.manage'), async (req, res) => {
    res.json({ pauses: await service.history(actorOf(req, res, staffCookie).venueId) });
  });

  app.post('/api/v1/venue/pause', canPause, guards.csrf, async (req, res) => {
    const parsed = pauseSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError('validation_error', PAUSE_VALIDATION_MESSAGE);
    const input = { duration: parsed.data.duration, reason: parsed.data.reason || null };
    res.json(await service.pause(actorOf(req, res, staffCookie), input));
  });

  app.delete('/api/v1/venue/pause', canPause, guards.csrf, async (req, res) => {
    res.json(await service.resume(actorOf(req, res, staffCookie)));
  });
}
