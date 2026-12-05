import type { Express } from 'express';
import { z } from 'zod';
import type { DemoCodesService } from '../application/demo-codes.service.js';
import { actorOf } from './actor.js';
import { readBody } from './body.js';
import type { Guards } from './guards.js';

const newCode = z.strictObject({
  label: z.string().max(40).nullish(),
  max_uses: z.int().min(1).max(10_000).nullish(),
  expires_at: z.iso
    .datetime({ offset: true })
    .refine((value) => new Date(value) > new Date())
    .nullish(),
});

const MESSAGE = 'label up to 40 characters, max_uses 1 to 10000, expires_at a future date and time';

/** Registers GET and POST /api/v1/demo-codes, both for settings.manage. */
export function registerDemoCodeRoutes(app: Express, service: DemoCodesService, guards: Guards): void {
  const { staffCookie } = guards;
  const canManage = guards.staff('settings.manage');

  app.get('/api/v1/demo-codes', canManage, async (req, res) => {
    res.json({ codes: await service.list(actorOf(req, res, staffCookie).venueId) });
  });

  app.post('/api/v1/demo-codes', canManage, guards.csrf, async (req, res) => {
    const body = readBody(req, res, newCode, MESSAGE);
    if (body === null) return;
    res.json(
      await service.create(actorOf(req, res, staffCookie), {
        label: body.label || null,
        maxUses: body.max_uses ?? null,
        expiresAt: body.expires_at ? new Date(body.expires_at) : null,
      }),
    );
  });
}
