import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createVenueRouter } from '../../src/routes/venue.js';
import { errorHandler } from '../../src/middleware/error-handler.js';
import type { VenueStatusService } from '../../src/venue/venue-status.service.js';

// The venue router with a scripted service: validation, the reason rules, the permission
// guard being applied to writes only, and a service failure reaching the error handler.

const ORIGIN = 'http://127.0.0.1:5283';
const CSRF = 'venue-router-csrf';
const BODY = {
  accepting_orders: true,
  paused: false,
  pause: null,
  open_now: true,
  closes_at: null,
  demo_mode: true,
};

const status = vi.fn();
const pause = vi.fn();
const resume = vi.fn();
const service = { status, pause, resume } as unknown as VenueStatusService;
const guard = vi.fn((_permission?: string) => {
  const handler: RequestHandler = (req, _res, next) => {
    (req as unknown as { staff: unknown }).staff = { venueId: 'v1', staffId: 's1' };
    next();
  };
  return handler;
});

function makeApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use(
    createVenueRouter({ service, guard, csrfAllowedOrigins: [ORIGIN], cookiePrefix: undefined }),
  );
  app.use(errorHandler);
  return app;
}

function writer(method: 'post' | 'delete', body?: unknown): request.Test {
  const app = makeApp();
  const path = '/api/v1/venue/pause';
  const base = method === 'post' ? request(app).post(path) : request(app).delete(path);
  const req = base.set('Origin', ORIGIN).set('Cookie', `bp_csrf=${CSRF}`).set('X-CSRF-Token', CSRF);
  return body === undefined ? req : req.send(body as object);
}

beforeEach(() => {
  vi.clearAllMocks();
  status.mockResolvedValue(BODY);
  pause.mockResolvedValue(BODY);
  resume.mockResolvedValue(BODY);
});

describe('venue router', () => {
  it('reads the status for the venue of the caller', async () => {
    const res = await request(makeApp()).get('/api/v1/venue/status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(BODY);
    expect(status).toHaveBeenCalledWith('v1');
  });

  it('guards the writes with orders.pause and leaves the read to any staff member', () => {
    makeApp();
    expect(guard).toHaveBeenCalledWith('orders.pause');
    expect(guard).toHaveBeenCalledWith();
  });

  it('turns an empty reason into null', async () => {
    await writer('post', { duration: '15m', reason: '' });
    expect(pause).toHaveBeenCalledWith('v1', 's1', { duration: '15m', reason: null });
  });

  it('passes a missing reason as null', async () => {
    await writer('post', { duration: '30m' });
    expect(pause).toHaveBeenCalledWith('v1', 's1', { duration: '30m', reason: null });
  });

  it('keeps a reason as sent', async () => {
    await writer('post', { duration: 'rest_of_day', reason: 'Fiesta' });
    expect(pause).toHaveBeenCalledWith('v1', 's1', { duration: 'rest_of_day', reason: 'Fiesta' });
  });

  it('answers 400 and does not call the service for a body that is not an object', async () => {
    const res = await writer('post', 'not json object');
    expect(res.status).toBe(400);
    expect(pause).not.toHaveBeenCalled();
  });

  it('resumes through the service', async () => {
    const res = await writer('delete');
    expect(res.status).toBe(200);
    expect(resume).toHaveBeenCalledWith('v1', 's1');
  });

  it('answers 500 without details when the service fails', async () => {
    status.mockRejectedValueOnce(new Error('database is down'));
    const res = await request(makeApp()).get('/api/v1/venue/status');
    expect(res.status).toBe(500);
    expect(res.text).not.toContain('database is down');
  });
});
