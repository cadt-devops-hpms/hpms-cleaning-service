# hpms-cleaning-service

Housekeeping and maintenance tasks for HPMS (guide §7). When a guest checks out, this service creates
a cleaning task on its own. It tells room-service when a room is clean or a repair is done.
NestJS 11 · Prisma 6 · PostgreSQL 16 · RabbitMQ 4 (`@golevelup/nestjs-rabbitmq`). Port **3004**.

Swagger UI: `http://localhost:3004/tasks/docs` (OpenAPI JSON at `/tasks/docs-json`).
The `x-api-key` header is declared in Swagger but enforced by Caddy, not here.

## Endpoints

| Method | Path | Success | Errors |
|---|---|---|---|
| `GET` | `/tasks?status=&type=&priority=&roomId=&limit=100` | 200 `Task[]`, URGENT/HIGH first, then oldest first | 400 |
| `GET` | `/tasks/:id` | 200 `Task` | 400, 404 |
| `POST` | `/tasks` `{ roomId, type, roomNumber?, priority?, blocksOccupancy?, assignedStaffName?, notes? }` | 201 `Task` | 400 |
| `PATCH` | `/tasks/:id/assign` `{ assignedStaffName }` | 200 | 400, 404, 409 |
| `PATCH` | `/tasks/:id/start` | 200 (`IN_PROGRESS`, sets `startedAt`) | 404, 409 |
| `PATCH` | `/tasks/:id/complete` `{ completedBy? }` | 200 (`COMPLETED`, sets `completedAt`, publishes) | 404, 409 |
| `PATCH` | `/tasks/:id/cancel` | 200 (`CANCELLED`) | 404, 409 |
| `GET` | `/health`, `/metrics` | terminus / Prometheus text | 503 DB down |

`POST /tasks` accepts only `ROUTINE_CLEANING` and `MAINTENANCE`; `CHECKOUT_CLEANING` comes only from
the check-out event. `blocksOccupancy` is allowed only on `MAINTENANCE` (400 otherwise).

Errors: `{ statusCode, message, error?, correlationId, path, timestamp }`, e.g.
409 `Cannot complete task: it is COMPLETED`.

## Lifecycle (guide §7.2)

| Action | Allowed from | To |
|---|---|---|
| `start` | `PENDING` | `IN_PROGRESS` |
| `complete` | `PENDING`, `IN_PROGRESS` | `COMPLETED` (straight from PENDING keeps the demo short) |
| `cancel` | `PENDING`, `IN_PROGRESS` | `CANCELLED` |
| `assign` | `PENDING`, `IN_PROGRESS` | unchanged |

Each action is one conditional `UPDATE ... WHERE status IN (...)`. Two concurrent
`complete` calls give one 200, one 409 and one event, never two.

## Events

| Direction | Routing key | When | Payload |
|---|---|---|---|
| consumes | `reservation.checked_out` | guest checks out | creates one `CHECKOUT_CLEANING` task, priority `HIGH` |
| publishes | `cleaning.task.completed` | a cleaning task completes | `taskId, roomId, reservationId, completedBy, completedAt` |
| publishes | `maintenance.task.created` | `POST /tasks` with `MAINTENANCE` | `taskId, roomId, blocksOccupancy` |
| publishes | `maintenance.task.resolved` | a maintenance task completes | `taskId, roomId, resolvedAt` |

- **Idempotent consumer:** `Task.triggeredByEventId` is unique, so a redelivered check-out event
  never creates a second task. Malformed events are logged and acked. DB errors are retried 3 times
  on `cleaning-service.q`, then dead-lettered to `cleaning-service.dlq`.
- **Correlation:** published events carry the HTTP request's `x-request-id` as `correlationId`
  (`nestjs-cls`). room-service logs it when it applies the event, so one Loki query shows both sides.
- **Known gap (guide §8.5, cut-list C1):** events are published *after* the DB commit. If the broker
  is unreachable at that moment, the task is saved but the event is lost, and the room stays `DIRTY` /
  `OUT_OF_SERVICE` until someone fixes it manually (`PATCH /rooms/:id/status`). The transactional
  outbox would close this gap.
- Cancelling a blocking `MAINTENANCE` task publishes nothing (the guide defines no event for it).
  The room stays `OUT_OF_SERVICE` until it is changed manually.

Without `RABBITMQ_URL` the consumer doesn't run and `EventsPublisher` only logs
`RabbitMQ disabled: event NOT published`. Tests rely on this.

## Environment

| Variable | Example | Purpose |
|---|---|---|
| `SERVICE_NAME` | `cleaning-service` | `service` on log lines, `producer` on events |
| `PORT` | `3004` | HTTP port |
| `DOCS_PREFIX` | `tasks` | Swagger at `/${DOCS_PREFIX}/docs` |
| `DATABASE_URL` | `postgresql://cleaning_user:…@localhost:5434/cleaning_db` | Postgres |
| `RABBITMQ_URL` | `amqp://hpms:…@localhost:5672` | Broker; optional locally, required on the VM |
| `TEST_DATABASE_URL` | `…/cleaning_db_test` | Integration tests use it instead of `DATABASE_URL` |
| `POSTGRES_USER/PASSWORD/DB` | | Read by the local `docker-compose.yml` |
| `LOG_LEVEL` | `info` | pino level (tests default to `silent`) |

Copy `.env.example` to `.env` and replace `change-me` with a real password
(`openssl rand -hex 24`). `.env` is gitignored.

## Running locally

```bash
docker compose up -d --wait                    # Postgres 16 on 127.0.0.1:5434 (cleaning_db + cleaning_db_test)
docker compose --profile events up -d --wait   # ... plus RabbitMQ (optional; skip if room-service's is running)
npm install
npx prisma migrate deploy
npm run start:dev                              # http://localhost:3004/tasks/docs
```

## Tests

```bash
npm test                    # unit: lifecycle table, which event each completion publishes, consumer, retry/DLQ
npm run test:integration    # real Postgres: ordering, 409s, duplicate + concurrent check-out events,
                            # concurrent completes, correlationId on published events, /metrics
npm run lint && npx tsc --noEmit
```

Before the first integration run, migrate the test DB:
`DATABASE_URL=$TEST_DATABASE_URL npx prisma migrate deploy`.

## Docker

```bash
docker build -t hpms-cleaning-service .
```

The entrypoint runs `prisma migrate deploy` and then starts the app. The image runs as non-root and
has a `/health` HEALTHCHECK. CI is the same as room-service's (guide §10.2), with
`SERVICE: cleaning-service`.
