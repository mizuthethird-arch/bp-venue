import { AppError } from '@barpraza/service-kit';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import type { InfoService } from '../application/info.service.js';
import type { VenueUpdate } from '../application/info.service.js';
import { actorOf } from './actor.js';
import { readBody, refuse } from './body.js';
import type { Guards } from './guards.js';

const optional = (max: number) => z.string().min(1).max(max).nullable();
const link = z
  .url({ protocol: /^https$/ })
  .max(500)
  .nullable();
const locale = z.enum(['es', 'gl']);

const update = z
  .strictObject({
    name: z.string().min(1).max(120),
    slug: z
      .string()
      .regex(/^[a-z0-9-]{1,60}$/)
      .nullable(),
    legal_name: optional(120),
    tax_id: optional(20),
    address_line: optional(200),
    postal_code: optional(12),
    city: optional(80),
    country: z.string().regex(/^[A-Z]{2}$/),
    lat: z.number().min(-90).max(90).nullable(),
    lng: z.number().min(-180).max(180).nullable(),
    phone_e164: z
      .string()
      .regex(/^\+[1-9]\d{6,14}$/)
      .nullable(),
    maps_url: link,
    instagram_url: link,
    facebook_url: link,
    default_locale: locale,
    amenities: z
      .array(z.strictObject({ key: z.string().regex(/^[a-z0-9_]{1,20}$/), value_text: optional(200) }))
      .max(50)
      .refine((items) => new Set(items.map((item) => item.key)).size === items.length),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0);

const faqList = z.strictObject({
  faqs: z
    .array(
      z.strictObject({
        locale,
        question: z.string().min(1).max(300),
        answer: z.string().min(1).max(2000),
        is_published: z.boolean(),
      }),
    )
    .max(100),
});

const UPDATE_MESSAGE = 'send at least one known field; links are https, the phone is in E.164 form';
const FAQ_MESSAGE = 'faqs is a list of locale (es or gl), question, answer and is_published';

export interface InfoRouteDeps {
  service: InfoService;
  guards: Guards;
  /** The venue the public routes answer for. */
  venueId: string;
}

/** Registers the public bar data and FAQ, and their edits (settings.manage and content.manage, with CSRF). */
export function registerInfoRoutes(app: Express, { service, guards, venueId }: InfoRouteDeps): void {
  const { staffCookie } = guards;
  const missing = () => new AppError('not_found', 'No such venue');

  const publicInfo: RequestHandler = async (_req, res) => {
    const venue = await service.publicInfo(venueId);
    if (venue === null) throw missing();
    res.json(venue);
  };
  app.get('/api/v1/venue', publicInfo);

  app.get('/api/v1/venue/profile', guards.staff('settings.manage'), async (req, res) => {
    const venue = await service.profile(actorOf(req, res, staffCookie).venueId);
    if (venue === null) throw missing();
    res.json(venue);
  });

  app.patch('/api/v1/venue', guards.staff('settings.manage'), guards.csrf, guards.pin, async (req, res) => {
    const body = readBody(req, res, update, UPDATE_MESSAGE);
    if (body === null) return;
    const venue = await service.change(actorOf(req, res, staffCookie), body as VenueUpdate);
    if (venue === null) throw missing();
    res.json(venue);
  });

  app.get('/api/v1/venue/faqs', async (req, res) => {
    const wanted = locale.optional().safeParse(req.query['locale']);
    if (!wanted.success) {
      refuse(res, 422, 'validation_error', 'locale is es or gl');
      return;
    }
    const filter = wanted.data ? { published: true, locale: wanted.data } : { published: true };
    res.json({ faqs: await service.faqs(venueId, filter) });
  });

  app.get('/api/v1/venue/faqs/all', guards.staff('content.manage'), async (req, res) => {
    res.json({ faqs: await service.faqs(actorOf(req, res, staffCookie).venueId, {}) });
  });

  app.put('/api/v1/venue/faqs', guards.staff('content.manage'), guards.csrf, async (req, res) => {
    const body = readBody(req, res, faqList, FAQ_MESSAGE);
    if (body === null) return;
    res.json({ faqs: await service.replaceFaqs(actorOf(req, res, staffCookie), body.faqs) });
  });
}
