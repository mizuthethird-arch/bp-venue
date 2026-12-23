import { createService, pingBroker, pingDb, type Broker, type createAuth, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import type { DemoCodesService } from './application/demo-codes.service.js';
import type { GoogleListingService } from './application/google-listing.service.js';
import type { InfoService } from './application/info.service.js';
import type { TablesService } from './application/tables.service.js';
import type { HoursService } from './application/hours.service.js';
import type { SettingsService } from './application/settings.service.js';
import type { VenueStatusService } from './application/venue-status.service.js';
import { registerAuditRoutes } from './http/audit.js';
import { registerDemoCodeRoutes } from './http/demo-codes.js';
import { registerGoogleBusinessRoutes } from './http/google-business.js';
import { createGuards, type GuardDeps } from './http/guards.js';
import { registerInfoRoutes } from './http/info.js';
import { registerTableRoutes } from './http/tables.js';
import { registerHoursRoutes } from './http/hours.js';
import { registerSettingsRoutes } from './http/settings.js';
import { registerInternalTableRoutes } from './http/internal-tables.js';
import { registerRulesRoutes } from './http/rules.js';
import type { RulesService } from './application/rules.service.js';
import { registerVenueRoutes } from './http/venue.js';

export interface AppDeps extends GuardDeps {
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff' | 'requireService'>;
  rules: RulesService;
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
  service: VenueStatusService;
  hours: HoursService;
  settings: SettingsService;
  info: InfoService;
  tables: TablesService;
  demoCodes: DemoCodesService;
  googleListing: GoogleListingService;
  /** The venue the public routes answer for. */
  venueId: string;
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
      registerVenueRoutes(app, deps.service, guards, deps.venueId);
      registerHoursRoutes(app, deps.hours, guards, deps.venueId);
      registerSettingsRoutes(app, deps.settings, guards);
      registerInfoRoutes(app, { service: deps.info, guards, venueId: deps.venueId });
      registerTableRoutes(app, deps.tables, guards);
      registerDemoCodeRoutes(app, deps.demoCodes, guards);
      registerGoogleBusinessRoutes(app, deps.googleListing, guards);
      registerRulesRoutes(app, { service: deps.rules, auth: deps.auth, venueId: deps.venueId });
      registerInternalTableRoutes(app, { service: deps.tables, auth: deps.auth, venueId: deps.venueId });
      registerAuditRoutes(app, { pool: deps.pool, guards });
    },
  });
}
