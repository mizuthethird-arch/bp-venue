import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { z } from 'zod';
import type { StaffPrincipal } from '../middleware/require-staff.js';
import { csrfProtection } from '../middleware/csrf.js';
import type { VenueStatusService } from '../venue/venue-status.service.js';

export const PAUSE_VALIDATION_MESSAGE =
  'duration must be 15m, 30m or rest_of_day; reason at most 200 characters';

const pauseSchema = z.object({
  duration: z.enum(['15m', '30m', 'rest_of_day']),
  reason: z.string().max(200).optional(),
});

export interface VenueRouterDeps {
  service: VenueStatusService;
  /** Builds the staff guard: any staff member when no permission is given. */
  guard: (permission?: string) => RequestHandler;
  csrfAllowedOrigins: ReadonlyArray<string>;
  cookiePrefix: '' | '__Host-' | undefined;
}

type GuardedRequest = Request & { staff: StaffPrincipal };

export function createVenueRouter(deps: VenueRouterDeps): Router {
  const router = Router();
  const csrf = csrfProtection({
    allowedOrigins: deps.csrfAllowedOrigins,
    csrfCookieName: `${deps.cookiePrefix ?? ''}bp_csrf`,
  });

  router.get(
    '/api/v1/venue/status',
    deps.guard(),
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const { staff } = req as GuardedRequest;
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).json(await deps.service.status(staff.venueId));
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/api/v1/venue/pause',
    csrf,
    deps.guard('orders.pause'),
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = pauseSchema.safeParse(req.body);
        if (!parsed.success) {
          res
            .status(400)
            .json({ error: { code: 'validation_error', message: PAUSE_VALIDATION_MESSAGE } });
          return;
        }
        const { staff } = req as GuardedRequest;
        const body = await deps.service.pause(staff.venueId, staff.staffId, {
          duration: parsed.data.duration,
          reason:
            parsed.data.reason === undefined || parsed.data.reason === ''
              ? null
              : parsed.data.reason,
        });
        res.status(200).json(body);
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    '/api/v1/venue/pause',
    csrf,
    deps.guard('orders.pause'),
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const { staff } = req as GuardedRequest;
        res.status(200).json(await deps.service.resume(staff.venueId, staff.staffId));
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
