import { createService, pingBroker, pingDb, type Broker, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import type { HoursService } from './application/hours.service.js';
import type { SettingsService } from './application/settings.service.js';
import type { VenueStatusService } from './application/venue-status.service.js';
import { createGuards, type GuardDeps } from './http/guards.js';
import { registerHoursRoutes } from './http/hours.js';
import { registerSettingsRoutes } from './http/settings.js';
import { registerVenueRoutes } from './http/venue.js';

export interface AppDeps extends GuardDeps {
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
  service: VenueStatusService;
  hours: HoursService;
  settings: SettingsService;
}

/** Builds bp-venue: the health routes of service-kit (/readyz checks MySQL and RabbitMQ) and the venue routes. */
export function buildApp(deps: AppDeps): Express {
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      const guards = createGuards(deps);
      registerVenueRoutes(app, deps.service, guards);
      registerHoursRoutes(app, deps.hours, guards);
      registerSettingsRoutes(app, deps.settings, guards);
    },
  });
}
