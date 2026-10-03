# Authorization, devices and the beta gate

This document covers what happens after a caller is identified: the middlewares in `apps/api/src/middlewares/` (`auth.ts`, `device.ts`), per-user rate limiting, the country-jump flag, device limits and the swap cap in `apps/api/src/services/devices.ts`, the `BETA_CLOSED` gate and roles.

## Key files

| Path | Role |
|---|---|
| `apps/api/src/middlewares/auth.ts` | `requireUser`, `requireAdmin`, JWKS cache, rate-limit call |
| `apps/api/src/middlewares/device.ts` | `requireDevice` (the checks themselves are `checkDevice` in `services/devices.ts`) |
| `apps/api/src/routes/devices.ts` | Device list, register, remove (HTTP) |
| `apps/api/src/services/devices.ts` | Device limits, swap cap, country-jump flag |
| `apps/api/src/routes/beta.ts` | Invite flow (behind `requireAdmin`) |
| `apps/api/wrangler.toml` | `API_LIMIT` rate-limit binding, `BETA_CLOSED`, `MIN_APP_VERSION` |
| `apps/api/tests/me.test.ts` | Tests for auth, device, swap, JWKS rotation |
| `apps/api/tests/beta.test.ts` | Tests for the closed-beta gate and admin routes |

## `requireUser`

Sets `db` (Drizzle over `DB`) on the Hono context, then authenticates by one of two paths.

```
Authorization: Bearer <jwt> ?
   yes -> jwtVerify(token, cachedJWKS, {algorithms:[EdDSA], issuer, audience, clockTolerance:30s})
            ok            -> userId = sub, role = <API_ORIGIN>/role claim, via = "bearer"
            no-matching-kid -> refetch JWKS once (throttled), retry once
            any other error -> 401 {error:"unauthorized"}
   no  -> auth.api.getSession(headers)
            session -> userId = session.user.id, role = user.role, via = "cookie"
            none    -> 401 {error:"unauthorized"}
then rate limit: API_LIMIT.limit({key: userId}) -> 429 {error:"rate_limited"} when exhausted
```

Context variables set: `db`, `userId`, `role` (`string | undefined`), `via` (`"bearer" | "cookie"`).

Important properties:

- **Bearer path is stateless.** No database read confirms the user still exists or is unbanned. The role comes from the token claim, so it can be up to 15 minutes stale.
- **Cookie path reads the session** (Better Auth handles expiry and revocation) and takes the role from the user row.
- **Any error other than "no matching key" is an immediate 401** with the same body: expired, bad signature, wrong issuer/audience, wrong algorithm and malformed tokens are indistinguishable to the caller.
- A token without `sub` is a 401.

### JWKS cache

| Setting | Value | Reason |
|---|---|---|
| Cache TTL | 10 minutes (`JWKS_CACHE_MS`), per isolate | Avoid a D1 read on every request; keys rotate every 90 days |
| Forced refetch | only when `jwtVerify` throws `JWKSNoMatchingKey`, and only if the last forced refetch was at least 60 s ago (`FORCED_REFETCH_MIN_MS`) | A rotation may make the cache stale, but the throttle is on time since the last **forced** refetch, not cache age, so an attacker sending forged `kid`s cannot buy one unauthenticated D1 read per request |
| Source | `auth.api.getJwks()` (calls the plugin in-process, no HTTP hop) | |
| Test seam | `__setJwksFetcherForTests(fn)` replaces the fetcher and clears the cache and the throttle | `apps/api/tests/helpers.ts` uses it to mint tokens without running the real OAuth flow |

Consequence: within 60 s of a forced refetch, a legitimately rotated key that appears afterwards will 401 until the throttle lapses or the TTL expires.

### Rate limiting

- Binding `API_LIMIT` (Workers Rate Limiting): **120 requests per 60 seconds per user id**, applied after authentication on every route that uses `requireUser`. Failure: `429 {"error":"rate_limited"}`.
- It is keyed by user id, not IP, so a stolen token and its owner share one budget, and unauthenticated traffic is not covered by it.
- `/api/auth/*` is not behind `API_LIMIT`. Better Auth's own limiter (`rateLimit.storage: "database"`, keyed by `cf-connecting-ip` and path) protects it, plus the OTP rule (3 per 60 s per IP per OTP path).
- `/v1/models` has an additional per-device limit in the audit log: see [model-delivery.md](model-delivery.md).

## `requireDevice`

Runs after `requireUser` on `/v1/events`, `/v1/models` and `/v1/models/:name/:version/blob`.

1. **Cookie sessions pass through untouched** (`via !== "bearer"`). Routes that must never serve a cookie caller (models) refuse it themselves with `403 bearer_required`. `/v1/events` therefore lets a cookie session through with no device check, and then reads `X-Device-Id` with a non-null assertion; a cookie caller without that header ends in a failed insert (`device_id` is NOT NULL), not a clean 4xx (see [telemetry.md](telemetry.md)).
2. `X-Device-Id` header missing -> `403 {error:"device_unknown"}`.
3. Device row missing or owned by another user -> `403 device_unknown` (an id that exists but belongs to someone else is indistinguishable from a missing one).
4. `revoked_at` set -> `403 device_revoked`.
5. **Country jump.** If `cf-ipcountry` is present, look for another **unrevoked** device of the same user whose `last_country` differs and whose `last_seen` is within the last hour. If one exists, insert an `audit_log` row `kind = "country_jump"` (with `device_id`, `ip`, `country`). It is a flag only: the request continues.
6. `UPDATE devices SET last_seen, last_ip, last_country` for this device, on every request that reaches this point.

Why the country-jump rule: two devices of one account in different countries within an hour suggests a shared account (see [../LICENSING.md](../LICENSING.md) for the threat model). It is deliberately a signal and not a block, since VPNs make a hard block noisy.

## Devices

Constants in `apps/api/src/services/devices.ts`: `MAX_UNREVOKED_DEVICES = 2`, `MAX_DEVICE_REMOVALS_PER_WINDOW = 3`, `DEVICE_REMOVAL_WINDOW_MS = 30 days`.

| Rule | Behaviour |
|---|---|
| Max active devices | 2 per user (rows with `revoked_at IS NULL`). A third `POST` gets `409 {error:"device_limit", devices:[...]}` listing the active ones so the UI can offer a swap, and writes `device_limit_hit` |
| Idempotent re-register | `POST` with an id that already exists for this user updates `name/platform/arch/appVersion/last_seen` and returns `200 {ok:true}` with no audit row and no limit check |
| Id collision | An id owned by another user gets `409 device_id_taken` |
| Removal | `DELETE /v1/devices/:id` sets `revoked_at` (rows are never deleted) and writes `device_removed` |
| Swap cap | Before removing, count this user's `device_removed` audit rows in the last 30 days. At 3 or more: `429 {error:"swap_limit", retryAfter:<ISO time>}`, where `retryAfter` is the oldest counted removal plus 30 days. The cap lives in `audit_log`, so it survives device revocation and cannot be reset by the client |
| Ownership | Another user's or unknown id on `DELETE` is `404 not_found` |
| Body validation | `id` is a UUID (max 64), `name` 1-100, `platform` 1-32, `arch` 1-32, `appVersion` 1-32; anything else `400 invalid_body` |

Because `audit_log` rows cascade with the user, deleting the account resets the counters (see [security.md](security.md)).

### Gotchas

- **A revoked device that re-registers gets `200 ok` but stays revoked.** The idempotent branch updates metadata and never clears `revoked_at`, so the desktop sees success and then `device_revoked` on its next authenticated call. The device must register a **new id**.
- **Removing an already-revoked device is allowed and counts again** toward the swap cap (the handler does not check `revoked_at`).
- **The active-device check and the insert are not atomic** (two selects and an insert on D1), so two simultaneous registrations could both pass the count.
- The `403 beta_invite_required` check happens before the "existing device" branch, so a downgraded account cannot even refresh an old device's metadata, while already-registered devices keep working for events and models (`requireDevice` never checks role).

## The beta gate (`BETA_CLOSED`)

`POST /v1/devices` checks `env.BETA_CLOSED === "true"` and that the caller's role (from token claim or session user) is `beta` or `admin`; otherwise `403 {error:"beta_invite_required"}`. No device means no `/v1/models` call succeeds, which means no decryption keys. That single check is how the closed beta is enforced end to end. Production has `BETA_CLOSED = "true"`; local is `"false"`. Set it to `"false"` at public launch.

The desktop maps the 403 to a `not_invited` state; after an invite it must refresh its token because the role rides in the JWT (up to 15 minutes otherwise).

## Roles

| Role | Source | Meaning |
|---|---|---|
| `user` (or null) | default | Signed-in; blocked from device registration while `BETA_CLOSED` |
| `beta` | set by `POST /v1/admin/beta/:userId/invite` | May register devices in the closed beta |
| `admin` | set by SQL only (`UPDATE user SET role='admin' WHERE email=...`, see [operations.md](operations.md)) | Everything `beta` can do, plus `GET /v1/admin/beta` and the invite route. Invite never downgrades an admin |

`requireAdmin` (in `apps/api/src/middlewares/auth.ts`) is `role === "admin"` from the context set by `requireUser`; it answers `403 {error:"forbidden"}`. It works on both bearer and cookie callers.

Roles are stored in `user.role` (Better Auth admin plugin column) and copied into the JWT at issue and refresh time.
