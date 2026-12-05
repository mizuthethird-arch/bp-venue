import {
  createAuth,
  createBroker,
  createLogger,
  createPool,
  createRelay,
  listenForShutdown,
} from '@barpraza/service-kit';
import { buildApp } from './app.js';
import { createDemoCodesService } from './application/demo-codes.service.js';
import { createInfoService } from './application/info.service.js';
import { createTablesService } from './application/tables.service.js';
import { createHoursService } from './application/hours.service.js';
import { createSettingsService } from './application/settings.service.js';
import { createVenueStatusService } from './application/venue-status.service.js';
import { loadVenueConfig } from './config.js';

const config = loadVenueConfig();
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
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
  info: createInfoService({ pool }),
  tables: createTablesService({ pool }),
  demoCodes: createDemoCodesService({ pool }),
  venueId: config.VENUE_ID,
  auth: createAuth({ jwksUrl: config.JWKS_URL, issuer: config.JWT_ISSUER, staffCookie: config.STAFF_COOKIE }),
  staffCookie: config.STAFF_COOKIE,
  csrfCookie: config.CSRF_COOKIE,
  csrfAllowedOrigins: config.CSRF_ALLOWED_ORIGINS,
});
const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
listenForShutdown({ server, pool, logger, consumers: [relay, { stop: () => broker.close() }] });
