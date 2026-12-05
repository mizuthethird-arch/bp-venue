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

The contract is `openapi/venue.yaml` of `@barpraza/contracts` (see `openapi.link`). Every change writes its events (`venue.status`, `venue.hours_changed`) and its `audit.entry`, with the values before and after, to the outbox in the same transaction. A special closure rules its business date in place of the weekly hours; the business date changes at 02:00 in Europe/Madrid.

The staff access token must carry `venue_id`, `role`, `permissions`, `stf` and `name`.

## Run the tests (Docker only)

```bash
sh scripts/docker-test.sh "pnpm test:ci"
```

Coverage must stay at 98%. `pnpm seed` loads the venue and its hours (`make seed` in bp-platform runs it).
