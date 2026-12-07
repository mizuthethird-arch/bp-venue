import type { DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import { z } from 'zod';
import { listAuditEntries } from '../infrastructure/audit.repository.js';
import { actorOf } from './actor.js';
import { refuse } from './body.js';
import type { Guards } from './guards.js';

const LIMIT_MESSAGE = 'limit is a whole number from 1 to 100';
const query = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Registers GET /api/v1/venue/audit, the audit log of the venue. Needs settings.manage. */
export function registerAuditRoutes(app: Express, deps: { pool: DbPool; guards: Guards }): void {
  app.get('/api/v1/venue/audit', deps.guards.staff('settings.manage'), async (req, res) => {
    const parsed = query.safeParse(req.query);
    if (!parsed.success) {
      refuse(res, 422, 'validation_error', LIMIT_MESSAGE);
      return;
    }
    const venueId = actorOf(req, res, deps.guards.staffCookie).venueId;
    const entries = await listAuditEntries(deps.pool, venueId, parsed.data.limit);
    res.json({ entries });
  });
}
