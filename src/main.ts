import {
  createAuth,
  createBroker,
  createLogger,
  createPool,
  createRelay,
  createSessionDenylist,
  listenForShutdown,
} from '@barpraza/service-kit';
import { Redis } from 'ioredis';
import { createGoogleBusiness } from './adapters/google-business.js';
import { buildApp } from './app.js';
import { createDemoCodesService } from './application/demo-codes.service.js';
import { createGoogleListingService } from './application/google-listing.service.js';
import { createInfoService } from './application/info.service.js';
import { createTablesService } from './application/tables.service.js';
import { createHoursService } from './application/hours.service.js';
import { createRulesService } from './application/rules.service.js';
import { createSettingsService } from './application/settings.service.js';
import { createVenueStatusService } from './application/venue-status.service.js';
import { loadVenueConfig } from './config.js';
import { createFlags } from './infrastructure/flags.js';
import { startWorker } from './infrastructure/worker.js';

const GOOGLE_EVERY_MS = 30_000;

const config = loadVenueConfig();
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 1 });
valkey.on('error', (error) => logger.error({ err: error }, 'valkey failed'));
const relay = createRelay({ pool, broker, onError: (error) => logger.error({ err: error }, 'outbox relay failed') });
relay.start();

const auth = createAuth({
  jwksUrl: config.JWKS_URL,
  issuer: config.JWT_ISSUER,
  staffCookie: config.STAFF_COOKIE,
  denylist: createSessionDenylist(valkey),
  identityUrl: config.IDENTITY_URL,
  clientId: 'venue',
  clientSecret: config.SERVICE_CLIENT_SECRET,
});
const hours = createHoursService({ pool });
const googleListing = createGoogleListingService({
  pool,
  venueId: config.VENUE_ID,
  hours,
  listing: createGoogleBusiness({ url: config.GOOGLE_BUSINESS_URL, token: config.GOOGLE_BUSINESS_TOKEN }),
  isEnabled: createFlags({ opsUrl: config.OPS_URL, getServiceToken: auth.getServiceToken }),
});

const app = buildApp({
  serviceName: config.SERVICE_NAME,
  pool,
  logger,
  broker,
  service: createVenueStatusService({ pool }),
  hours,
  settings: createSettingsService({ pool }),
  rules: createRulesService({ pool }),
  info: createInfoService({ pool }),
  tables: createTablesService({ pool }),
  demoCodes: createDemoCodesService({ pool }),
  googleListing,
  venueId: config.VENUE_ID,
  auth,
  staffCookie: config.STAFF_COOKIE,
  csrfCookie: config.CSRF_COOKIE,
  csrfAllowedOrigins: config.CSRF_ALLOWED_ORIGINS,
  jwksUrl: config.JWKS_URL,
  jwtIssuer: config.JWT_ISSUER,
});
const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
const googleWorker = startWorker([googleListing.syncIfChanged], GOOGLE_EVERY_MS, (error) =>
  logger.error({ err: error }, 'google hours failed'),
);
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [googleWorker, relay, { stop: () => broker.close() }, { stop: async () => valkey.disconnect() }],
});
