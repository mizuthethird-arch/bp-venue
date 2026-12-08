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
import { buildApp } from './app.js';
import { createDemoCodesService } from './application/demo-codes.service.js';
import { createInfoService } from './application/info.service.js';
import { createTablesService } from './application/tables.service.js';
import { createHoursService } from './application/hours.service.js';
import { createRulesService } from './application/rules.service.js';
import { createSettingsService } from './application/settings.service.js';
import { createVenueStatusService } from './application/venue-status.service.js';
import { loadVenueConfig } from './config.js';

const config = loadVenueConfig();
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 1 });
valkey.on('error', (error) => logger.error({ err: error }, 'valkey failed'));
const relay = createRelay({ pool, broker, onError: (error) => logger.error({ err: error }, 'outbox relay failed') });
relay.start();

const app = buildApp({
  serviceName: config.SERVICE_NAME,
  pool,
  logger,
  broker,
  service: createVenueStatusService({ pool }),
  hours: createHoursService({ pool }),
  settings: createSettingsService({ pool }),
  rules: createRulesService({ pool }),
  info: createInfoService({ pool }),
  tables: createTablesService({ pool }),
  demoCodes: createDemoCodesService({ pool }),
  venueId: config.VENUE_ID,
  auth: createAuth({
    jwksUrl: config.JWKS_URL,
    issuer: config.JWT_ISSUER,
    staffCookie: config.STAFF_COOKIE,
    denylist: createSessionDenylist(valkey),
  }),
  staffCookie: config.STAFF_COOKIE,
  csrfCookie: config.CSRF_COOKIE,
  csrfAllowedOrigins: config.CSRF_ALLOWED_ORIGINS,
  jwksUrl: config.JWKS_URL,
  jwtIssuer: config.JWT_ISSUER,
});
const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [relay, { stop: () => broker.close() }, { stop: async () => valkey.disconnect() }],
});
