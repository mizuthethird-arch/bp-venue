# bp-venue

Venue status, order pauses and the business clock of Bar Praza. Express 5 on `@barpraza/service-kit`, MySQL 8.4 (database `venue`).

## Routes

| Route                        | Who                     |
| ---------------------------- | ----------------------- |
| `GET /api/v1/venue/status`   | any staff member        |
| `POST /api/v1/venue/pause`   | `orders.pause` and CSRF |
| `DELETE /api/v1/venue/pause` | `orders.pause` and CSRF |

The contract is `openapi/venue.yaml` of `@barpraza/contracts` (see `openapi.link`). Each pause and resume writes `venue.status` and `audit.entry` to the outbox in the same transaction.

The staff access token must carry `venue_id`, `role`, `permissions`, `stf` and `name`.

## Run the tests (Docker only)

```bash
sh scripts/docker-test.sh "pnpm test:ci"
```

Coverage must stay at 98%. `pnpm seed` loads the venue and its hours (`make seed` in bp-platform runs it).
