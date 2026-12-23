import { loadConfig, type EnvSource } from '@barpraza/service-kit';
import { z } from 'zod';

/** Reads the settings of bp-venue on top of the common ones. */
export function loadVenueConfig(source: EnvSource = process.env) {
  return loadConfig(
    {
      VENUE_ID: z.string().min(1),
      VALKEY_URL: z.url(),
      JWKS_URL: z.url(),
      JWT_ISSUER: z.string().min(1),
      IDENTITY_URL: z.url(),
      OPS_URL: z.url(),
      SERVICE_CLIENT_SECRET: z.string().min(1),
      GOOGLE_BUSINESS_URL: z.url().default('http://wiremock:8080/google-business/v1/locations/dev'),
      GOOGLE_BUSINESS_TOKEN: z.string().min(1).default('dev'),
      STAFF_COOKIE: z.string().min(1).default('__Host-bp_s_at'),
      CSRF_COOKIE: z.string().min(1).default('__Host-bp_csrf'),
      CSRF_ALLOWED_ORIGINS: z
        .string()
        .min(1)
        .transform((value) => value.split(',').map((origin) => origin.trim())),
    },
    source,
  );
}
