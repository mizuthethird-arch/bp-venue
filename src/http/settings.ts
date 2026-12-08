import { AppError } from '@barpraza/service-kit';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { SettingsService } from '../application/settings.service.js';
import type { SettingsChange } from '../infrastructure/settings.repository.js';
import { actorOf } from './actor.js';
import { readBody, refuse } from './body.js';
import type { Guards } from './guards.js';

const notEmpty = (value: object): boolean => Object.keys(value).length > 0;

const orderRules = z
  .strictObject({
    min_prep_minutes: z.int().min(5).max(120),
    last_order_before_close_min: z.int().min(0).max(180),
    slot_minutes: z.int().min(5).max(60),
    max_orders_per_slot: z.int().min(1).max(50),
  })
  .partial()
  .refine(notEmpty);

const toggles = z
  .strictObject({
    demo_mode: z.boolean(),
    accepting_orders: z.boolean(),
    pay_at_pickup_enabled: z.boolean(),
    online_payment_enabled: z.boolean(),
    console_sound: z.boolean(),
    auto_soldout_at_zero: z.boolean(),
  })
  .partial()
  .refine(notEmpty);

const RULES_MESSAGE =
  'min_prep_minutes 5-120, last_order_before_close_min 0-180, slot_minutes 5-60, max_orders_per_slot 1-50';
const TOGGLES_MESSAGE = 'send at least one known toggle, each true or false';

const noSettings = () => new AppError('not_found', 'The venue has no settings');

/** Registers the settings and order rule routes. Toggles need settings.manage, rules need hours.manage. */
export function registerSettingsRoutes(app: Express, service: SettingsService, guards: Guards): void {
  const { staffCookie } = guards;

  async function save(req: Request, res: Response, change: SettingsChange): Promise<void> {
    const settings = await service.change(actorOf(req, res, staffCookie), change);
    if (settings === null) throw noSettings();
    res.json(settings);
  }

  app.get('/api/v1/venue/settings', guards.staff(), async (req, res) => {
    const settings = await service.settings(actorOf(req, res, staffCookie).venueId);
    if (settings === null) throw noSettings();
    res.json(settings);
  });

  app.patch('/api/v1/venue/order-rules', guards.staff('hours.manage'), guards.csrf, async (req, res) => {
    const body = readBody(req, res, orderRules, RULES_MESSAGE);
    if (body !== null) await save(req, res, body as SettingsChange);
  });

  app.patch('/api/v1/venue/settings', guards.staff('settings.manage'), guards.csrf, guards.pin, async (req, res) => {
    const body = readBody(req, res, toggles, TOGGLES_MESSAGE);
    if (body === null) return;
    if (body.online_payment_enabled === true) {
      refuse(res, 409, 'not_available', 'Online payment is not available yet');
      return;
    }
    await save(req, res, body as SettingsChange);
  });
}
