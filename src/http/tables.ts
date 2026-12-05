import type { Express } from 'express';
import { z } from 'zod';
import type { TablesService } from '../application/tables.service.js';
import { actorOf } from './actor.js';
import { readBody, refuse } from './body.js';
import type { Guards } from './guards.js';

const table = z.strictObject({
  id: z.string().max(36).optional(),
  label: z.string().min(1).max(20),
  seats: z.int().min(1).max(100).nullable().default(null),
  is_active: z.boolean().default(true),
});

const floor = z.strictObject({
  zones: z
    .array(
      z.strictObject({
        id: z.string().max(36).optional(),
        name: z.string().min(1).max(40),
        tables: z.array(table).max(100),
      }),
    )
    .max(20)
    .refine((zones) => {
      const labels = zones.flatMap((zone) => zone.tables.map((item) => item.label.toLowerCase()));
      return new Set(labels).size === labels.length;
    }),
});

const MESSAGE = 'zones need a name and their tables a label that is not repeated';

/** Registers GET /api/v1/tables (orders.view) and PUT /api/v1/tables (settings.manage and CSRF). */
export function registerTableRoutes(app: Express, service: TablesService, guards: Guards): void {
  const { staffCookie } = guards;

  app.get('/api/v1/tables', guards.staff('orders.view'), async (req, res) => {
    res.json({ zones: await service.zones(actorOf(req, res, staffCookie).venueId) });
  });

  app.put('/api/v1/tables', guards.staff('settings.manage'), guards.csrf, async (req, res) => {
    const body = readBody(req, res, floor, MESSAGE);
    if (body === null) return;
    const zones = await service.replace(actorOf(req, res, staffCookie), body.zones);
    if (zones === null) {
      refuse(res, 422, 'validation_error', 'an id is unknown or repeated');
      return;
    }
    res.json({ zones });
  });
}
