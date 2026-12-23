# bp-venue

Venue status, order pauses and the business clock of Bar Praza. Express 5 on `@barpraza/service-kit`, MySQL 8.4 (database `venue`).

## Routes

| Route                                                                      | Who                              |
| -------------------------------------------------------------------------- | -------------------------------- |
| `GET /api/v1/venue/status`                                                 | any staff member                 |
| `POST /api/v1/venue/pause`                                                 | `orders.pause` and CSRF          |
| `DELETE /api/v1/venue/pause`                                               | `orders.pause` and CSRF          |
| `GET /api/v1/venue/hours`, `GET /api/v1/venue/settings`                    | any staff member                 |
| `PUT /api/v1/venue/hours`, `PATCH /api/v1/venue/order-rules`               | `hours.manage` and CSRF          |
| `GET`, `POST /api/v1/venue/closures`, `DELETE /api/v1/venue/closures/{id}` | `hours.manage` (CSRF on changes) |
| `PATCH /api/v1/venue/settings`                                             | `settings.manage` and CSRF       |

| Route                                         | Who                                                 |
| --------------------------------------------- | --------------------------------------------------- |
| `GET /api/v1/venue`, `GET /api/v1/venue/faqs` | anyone, no session (never the tax id or legal name) |
| `PATCH /api/v1/venue`                         | `settings.manage` and CSRF                          |
| `PUT /api/v1/venue/faqs`                      | `content.manage` and CSRF                           |
| `GET /api/v1/tables`                          | `orders.view`                                       |
| `PUT /api/v1/tables`                          | `settings.manage` and CSRF                          |
| `GET`, `POST /api/v1/demo-codes`              | `settings.manage` (CSRF on create)                  |

| Route                                            | Who                            |
| ------------------------------------------------ | ------------------------------ |
| `GET /api/v1/integrations/google-business`       | `integrations.manage`          |
| `POST /api/v1/integrations/google-business/sync` | `integrations.manage` and CSRF |

## Hours on Google

Every 30 seconds the service compares the hours and coming closures with the last ones Google took, and sends them when they differ. When Google refuses it waits 1, 2, 4 minutes and so on, up to an hour. The flag `venue.google_hours` of bp-ops turns it on. Settings: `GOOGLE_BUSINESS_URL` (the location), `GOOGLE_BUSINESS_TOKEN`, `IDENTITY_URL`, `OPS_URL` and `SERVICE_CLIENT_SECRET_FILE`. The default is WireMock.

## Notes

The public routes answer for `VENUE_ID`. Demo codes are stored as SHA-256 hashes and shown once; they are accepted only while `demo_mode` is on.

The contract is `openapi/venue.yaml` of `@barpraza/contracts` (see `openapi.link`). Every change writes its events (`venue.status`, `venue.hours_changed`) and its `audit.entry`, with the values before and after, to the outbox in the same transaction. A special closure rules its business date in place of the weekly hours; the business date changes at 02:00 in Europe/Madrid.

The staff access token must carry `venue_id`, `role`, `permissions`, `stf` and `name`.

## Run the tests (Docker only)

```bash
sh scripts/docker-test.sh "pnpm test:ci"
```

Coverage must stay at 98%. `pnpm seed` loads the venue and its hours (`make seed` in bp-platform runs it).
