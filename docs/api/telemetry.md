# Telemetry ingestion

This document covers `apps/api/src/routes/events.ts` and `apps/api/src/services/events.ts`: how the desktop app's usage events are accepted and stored, how retries are deduplicated, and what is and is not collected.

## Key files

| Path | Role |
|---|---|
| `apps/api/src/routes/events.ts` | `POST /v1/events` |
| `apps/api/src/services/events.ts` | Batch schema, chunked insert (D1's 100-parameter cap) |
| `apps/api/src/db/schema.ts` | `events` table |
| `apps/api/src/middlewares/` | `requireUser` + `requireDevice` in front of the route |
| `apps/desktop/main/features/account/telemetryEvents.ts` | `toLlmCallEvent()`: the client-side allowlist of what may leave the machine |
| `apps/desktop/main/features/account/telemetry.ts` | The outbox and watermark sync that calls this route |
| `apps/api/tests/me.test.ts` | Dedupe test |
| `../LICENSING.md` (section 9) | Analytics rules and event catalogue |

## The route

`POST /v1/events`, `requireUser` then `requireDevice`.

- Body: a JSON array of at most **200** events. Each event: `id` (UUID, at most 64 chars), `name` (1-64 chars), `props` (optional object, at most **8 KiB** of JSON when serialised), `clientTs` (any date string or number that `z.coerce.date()` accepts).
- Any validation failure, non-JSON body, or an oversized batch is `400 invalid_body` for the whole batch (no partial accept).
- An empty array returns `200 {ok:true, inserted:0}` without touching the database.
- Otherwise one multi-row `INSERT ... ON CONFLICT DO NOTHING`, then `200 {ok:true, inserted:N}`.
- Each row stores `user_id` (from the token), `device_id` (the `X-Device-Id` header), `name`, `props`, `client_ts` (the client's clock), `received_at` (server clock).

### Dedupe

`events.id` is the client-generated UUID and the primary key. The client's outbox retries a batch until it is acknowledged; a replay hits the conflict clause and inserts nothing. The response's `inserted` is the **size of the request**, not the number of new rows, so it cannot be used to tell whether a replay was a duplicate. The test `replaying the same batch inserts no duplicate rows` checks the table, not the count.

Because the primary key is global, one client id can only ever be stored once, even across users; a second user posting an existing id is silently dropped.

## What is collected

The API is schema-agnostic: `name` and `props` are free-form, so **what leaves the machine is decided by the desktop**. `toLlmCallEvent()` in `apps/desktop/main/features/account/telemetryEvents.ts` is the allowlist: counts, models and durations, never content, series slugs or file paths. The desktop syncs its local `llm_calls` ledger to this route with an id watermark.

What the server itself adds or observes:

| Data | Where | Note |
|---|---|---|
| Account id | `events.user_id` | From the verified token |
| Device id | `events.device_id` | From the header, after registration is verified |
| Timestamps | `client_ts`, `received_at` | |
| IP address and country | **not stored on the event**; `requireDevice` writes them to the `devices` row (`last_ip`, `last_country`) on every authenticated device call | |

What the API does **not** do: it does not inspect or filter `props`. If a client sent content in `props` the server would store it. Enforcement is client-side by design (the allowlist) and by the 8 KiB cap.

Erasure: `DELETE /v1/me` cascades to `events` (FK `user_id`).

## Gotchas

- **No server-side allowlist.** A change to what the desktop sends needs privacy review in the desktop repo, not here.
- **`requireDevice` lets cookie sessions through**, and the handler reads `X-Device-Id` without checking it. Only the desktop is expected to call this route; a cookie caller without that header would fail at insert (`device_id` is NOT NULL) instead of getting a clean 4xx.
- **Blocked callers:** an unregistered or revoked device gets `403`, so events from a device removed by the swap flow are rejected. The client must handle a `403` without retrying forever.
- **`clientTs` is untrusted** (client clock); use `received_at` for server-side ordering.
- **The events table has no retention policy** in this repo; nothing prunes it.
