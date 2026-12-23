import { AppError } from '@barpraza/service-kit';
import type { Express } from 'express';
import { z } from 'zod';
import type { HoursService } from '../application/hours.service.js';
import { businessDate, shiftDate } from '../domain/business-clock.js';
import { actorOf } from './actor.js';
import { readBody, refuse } from './body.js';
import type { Guards } from './guards.js';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** A second shift is optional. It starts after the first one closes, which then ends the same day. */
function isValidSecondShift(day: {
  opens_at?: string | null | undefined;
  closes_at?: string | null | undefined;
  second_opens_at?: string | null | undefined;
  second_closes_at?: string | null | undefined;
}): boolean {
  if (!day.second_opens_at && !day.second_closes_at) return true;
  if (!day.second_opens_at || !day.second_closes_at) return false;
  const closes = String(day.closes_at);
  return closes > String(day.opens_at) && day.second_opens_at > closes;
}

const day = z
  .strictObject({
    weekday: z.int().min(1).max(7),
    is_open: z.boolean(),
    opens_at: time.nullish(),
    closes_at: time.nullish(),
    second_opens_at: time.nullish(),
    second_closes_at: time.nullish(),
  })
  .refine((value) => !value.is_open || (Boolean(value.opens_at) && Boolean(value.closes_at)))
  .refine((value) => !value.is_open || isValidSecondShift(value));

const week = z.strictObject({
  days: z
    .array(day)
    .length(7)
    .refine((days) => new Set(days.map((item) => item.weekday)).size === 7),
});

function isRealDate(date: string): boolean {
  return shiftDate(date, 0) === date;
}

const closure = z
  .strictObject({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine(isRealDate),
    closed_all_day: z.boolean(),
    opens_at: time.nullish(),
    closes_at: time.nullish(),
    note: z.string().max(200).nullish(),
  })
  .refine((value) => value.closed_all_day || (Boolean(value.opens_at) && Boolean(value.closes_at)));

const WEEK_MESSAGE =
  'days must list the seven weekdays once; an open day needs opens_at and closes_at as HH:MM; a second shift starts after the first closes';
const CLOSURE_MESSAGE = 'a closure needs a date from today on, and opens_at and closes_at unless closed all day';

/** Registers the weekly hours and special closure routes. Changes need hours.manage and CSRF. Anyone can read public-hours. */
export function registerHoursRoutes(app: Express, service: HoursService, guards: Guards, venueId: string): void {
  const { staffCookie } = guards;
  const canManage = guards.staff('hours.manage');

  app.get('/api/v1/venue/hours', guards.staff(), async (req, res) => {
    res.json(await service.hours(actorOf(req, res, staffCookie).venueId));
  });

  app.get('/api/v1/venue/public-hours', async (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json(await service.publicHours(venueId));
  });

  app.put('/api/v1/venue/hours', canManage, guards.csrf, async (req, res) => {
    const body = readBody(req, res, week, WEEK_MESSAGE);
    if (body === null) return;
    const days = [...body.days]
      .sort((a, b) => a.weekday - b.weekday)
      .map((item) => ({
        weekday: item.weekday,
        isOpen: item.is_open,
        opensAt: item.is_open ? String(item.opens_at) : null,
        closesAt: item.is_open ? String(item.closes_at) : null,
        secondOpensAt: item.is_open ? (item.second_opens_at ?? null) : null,
        secondClosesAt: item.is_open ? (item.second_closes_at ?? null) : null,
      }));
    res.json(await service.replaceWeek(actorOf(req, res, staffCookie), days));
  });

  app.get('/api/v1/venue/closures', canManage, async (req, res) => {
    res.json({ closures: await service.closures(actorOf(req, res, staffCookie).venueId) });
  });

  app.post('/api/v1/venue/closures', canManage, guards.csrf, async (req, res) => {
    const body = readBody(req, res, closure, CLOSURE_MESSAGE);
    if (body === null) return;
    if (body.date < businessDate(new Date())) {
      refuse(res, 422, 'validation_error', CLOSURE_MESSAGE);
      return;
    }
    const created = await service.addClosure(actorOf(req, res, staffCookie), {
      date: body.date,
      closedAllDay: body.closed_all_day,
      opensAt: body.closed_all_day ? null : String(body.opens_at),
      closesAt: body.closed_all_day ? null : String(body.closes_at),
      note: body.note || null,
    });
    if (created === null) {
      refuse(res, 422, 'validation_error', 'that date already has a closure');
      return;
    }
    res.json(created);
  });

  app.delete('/api/v1/venue/closures/:id', canManage, guards.csrf, async (req, res) => {
    const id = String(req.params['id']);
    if (!(await service.removeClosure(actorOf(req, res, staffCookie), id))) {
      throw new AppError('not_found', 'No such closure');
    }
    res.json({ id });
  });
}
