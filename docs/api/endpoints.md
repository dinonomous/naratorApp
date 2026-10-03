# Endpoint reference

This document lists every route the Worker answers: `/health`, every `/v1/*` route (derived from `apps/api/src/routes/*`) and a summary of the Better Auth surface under `/api/auth/*`.

## Key files

| Path | Role |
|---|---|
| `apps/api/src/index.ts` | Mounts `/api/auth/*`, `/v1/*`, `/health` |
| `apps/api/src/routes/me.ts` | `/v1/me`, `/v1/me/sign-out-everywhere` |
| `apps/api/src/routes/devices.ts` | `/v1/devices*` |
| `apps/api/src/routes/events.ts` | `/v1/events` |
| `apps/api/src/routes/beta.ts` | `/v1/beta/applications`, `/v1/admin/beta*` |
| `apps/api/src/routes/models.ts` | `/v1/models`, `/v1/models/:name/:version/blob` |
| `apps/api/src/middlewares/` | Auth, device, origin and rate-limit errors shared by all of the above |

## Conventions

- Bodies are JSON; errors are `{ "error": "<code>" }` (plus extra fields where noted). Timestamps in responses are ISO-8601 strings (Drizzle `timestamp_ms` columns serialised by JSON).
- **Auth column:** `bearer` = `Authorization: Bearer <JWT>`; `cookie` = Better Auth session cookie; `user` = either. `+device` = also `X-Device-Id` of a registered, unrevoked device (bearer only; cookie skips the device check).
- **Errors that any `requireUser` route can return** (not repeated below):

| Status | Body | When |
|---|---|---|
| 401 | `{"error":"unauthorized"}` | No/invalid/expired token or no session |
| 429 | `{"error":"rate_limited"}` | More than 120 requests / 60 s for this user (`API_LIMIT`) |
| 403 | `{"error":"forbidden_origin"}` | Mutating request with no `Bearer` header whose `Origin` is not `WEB_ORIGIN` (applies to every `/v1` route) |

- **Errors added by `requireDevice`** (bearer only): `403 device_unknown` (header missing, unknown id, or someone else's), `403 device_revoked`.
- Audit rows are described in [security.md](security.md#audit-log-kinds).

## Summary

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | none | Liveness |
| GET, POST | `/api/auth/*` | varies | Better Auth (see below) |
| GET | `/v1/me` | user | Profile |
| DELETE | `/v1/me` | user | Delete account |
| POST | `/v1/me/sign-out-everywhere` | user | Revoke all sessions and OAuth tokens |
| GET | `/v1/devices` | user | List active devices |
| POST | `/v1/devices` | user | Register or refresh a device |
| DELETE | `/v1/devices/:id` | user | Revoke a device |
| POST | `/v1/events` | user + device | Ingest telemetry batch |
| POST | `/v1/beta/applications` | user | Submit or update a beta application |
| GET | `/v1/admin/beta` | user, role admin | List applications |
| POST | `/v1/admin/beta/:userId/invite` | user, role admin | Invite an applicant |
| GET | `/v1/models` | bearer + device | Model manifest with keys |
| GET | `/v1/models/:name/:version/blob` | bearer + device | Model bytes (Range) |

## `GET /health`

No auth, no bindings touched. `200 {"ok":true}`.

## `/api/auth/*` (Better Auth)

Only `GET` and `POST` are routed. The whole surface of the configured plugins is reachable; the parts this project uses:

| Path | Method | Used by | Notes |
|---|---|---|---|
| `/api/auth/sign-in/social` | POST | web | Google. Requires `x-captcha-response` (Turnstile) |
| `/api/auth/callback/google` | GET | browser redirect | Google's redirect URI (`https://narrator-api.dineshwar.me/api/auth/callback/google`, plus the localhost one for dev) |
| `/api/auth/email-otp/send-verification-otp` | POST | web | Sends the 6-digit code. Turnstile required. 3 per 60 s per IP |
| `/api/auth/sign-in/email-otp` | POST | web | Verifies the code, creates the session. Turnstile required. 3 per 60 s per IP |
| `/api/auth/get-session`, `/sign-out`, `/list-sessions`, ... | GET/POST | web | Standard session endpoints |
| `/api/auth/oauth2/authorize` | GET | desktop (browser) | Start of the PKCE flow; redirects to `WEB_ORIGIN/sign-in` when there is no session |
| `/api/auth/oauth2/token` | POST (form) | desktop | Code exchange and refresh. Public client, no secret |
| `/api/auth/oauth2/revoke`, `/introspect`, `/userinfo`, `/end-session`, `/consent`, `/continue` | GET/POST | provider plugin | Provided by `@better-auth/oauth-provider` |
| `/api/auth/jwks` | GET | the Worker itself, anyone | Public key set for the EdDSA access tokens |
| `/api/auth/.well-known/openid-configuration`, `/.well-known/oauth-authorization-server` | GET | discovery | Provider metadata |
| `/api/auth/admin/*` | POST/GET | admin | Better Auth admin plugin (`ban-user`, `set-role`, `list-users`, ...). Requires an admin session |

Not documented here: the many other stock Better Auth endpoints (`sign-up/email`, `change-email`, ...). Email/password is not configured, so those are inert, but they are reachable paths; see [security.md](security.md#whats-deliberately-not-prevented). Flow and token details: [authentication.md](authentication.md).

## `GET /v1/me`

- Auth: user.
- Response `200`: `{ id, email, name, image | null, role, plan }`. `role` is read from the `user` row (default `"user"`), so unlike the JWT claim it is never stale. `plan` is the constant `"free"`.
- Errors: `404 not_found` if the user row is gone.
- Audit: none.

## `DELETE /v1/me`

- Auth: user.
- Effect: deletes the `user` row. Foreign-key cascades remove sessions, accounts, OAuth tokens/consents, devices, audit rows, events and the beta application (see [data-model.md](data-model.md#relations-and-cascades)).
- Response `200 {"ok":true}`.
- Audit: none is written, and existing audit rows for the user are deleted by the cascade.

## `POST /v1/me/sign-out-everywhere`

- Auth: user (bearer or cookie).
- Effect: deletes all the user's `session`, `oauth_refresh_token` and `oauth_access_token` rows. Already-issued JWTs still verify until they expire (15 min).
- Response `200 {"ok":true}`.
- Audit: `logout`, `device_id` null, `meta: {"everywhere": true}`.

## `GET /v1/devices`

- Auth: user.
- Response `200 {"devices":[ <devices row> ]}`: every unrevoked device of the caller, all columns (`id, userId, name, platform, arch, appVersion, firstSeen, lastSeen, lastIp, lastCountry, revokedAt`).
- Audit: none.

## `POST /v1/devices`

- Auth: user. Body: `{ id: uuid(<=64), name: 1-100, platform: 1-32, arch: 1-32, appVersion: 1-32 }`.
- Responses:

| Status | Body | Meaning |
|---|---|---|
| 201 | `{ok:true}` | New device registered |
| 200 | `{ok:true}` | Device already owned by caller: metadata and `last_seen` updated |
| 400 | `invalid_body` | Validation failed or body is not JSON |
| 403 | `beta_invite_required` | `BETA_CLOSED === "true"` and role not `beta`/`admin` (checked before anything else after validation) |
| 409 | `device_id_taken` | Id belongs to another user |
| 409 | `{error:"device_limit", devices:[...]}` | Two unrevoked devices already exist |

- Audit: `device_added` (201), `device_limit_hit` (limit 409). None on the 200 branch.
- A previously revoked device id returns 200 but stays revoked ([gotcha](authorization-and-devices.md#gotchas)).

## `DELETE /v1/devices/:id`

- Auth: user.
- Responses: `200 {ok:true}`; `404 not_found` (unknown or someone else's id); `429 {error:"swap_limit", retryAfter:<ISO>}` when the user already has 3 `device_removed` rows in the last 30 days.
- Effect: sets `revoked_at`; the row remains.
- Audit: `device_removed`.

## `POST /v1/events`

- Auth: user + device (`X-Device-Id`).
- Body: JSON array, at most 200 items, each `{ id: uuid(<=64), name: 1-64 chars, props?: object (<= 8 KiB of JSON), clientTs: date }`.
- Responses: `200 {ok:true, inserted:N}` (`N` is the number of events in the request, duplicates included; empty array gives `inserted:0`); `400 invalid_body`.
- Behaviour: `INSERT ... ON CONFLICT DO NOTHING` on the event `id`, so retries never duplicate. Details: [telemetry.md](telemetry.md).
- Audit: none.

## `POST /v1/beta/applications`

- Auth: user. Body: strict object (unknown keys rejected). Fields: `name` (trimmed 1-80), `platforms` (array of `youtube|shorts|tiktok|reels|facebook|other`), `link?` (<=200), `size` (`idea|lt1k|1k_10k|10k_100k|100k_plus`), `method` (`by_hand|editor|ai_tool|not_started`), `genres` (>=1 of `action|power_fantasy|murim|romance|drama|horror|comedy|isekai|other`), `volume` (`1_5|5_20|20_50|50_plus`), `lang` (`en|hi|both|other`), `langOther?` (<=40), `os` (`windows|macos|linux|unsure`), `notes?` (<=2000).
- Response `200 {ok:true, status}` where `status` is the row's status **before** this submit (`pending` for a first submit). Errors: `400 invalid_body`, `404 not_found` (user row missing).
- Effect: insert on first submit, otherwise overwrite `answers` and `updated_at` (status unchanged). Emails: see [beta.md](beta.md).
- Audit: none.

## `GET /v1/admin/beta`

- Auth: user with role `admin`; else `403 {error:"forbidden"}`.
- Response `200 {applications:[{userId, email, answers, status, createdAt, updatedAt}]}`, newest first (inner join with `user`).
- Audit: none.

## `POST /v1/admin/beta/:userId/invite`

- Auth: role `admin`.
- Effect: application `status = "invited"`; `user.role = "beta"` unless the user is already `admin`; sends the invite email (best effort). Idempotent.
- Responses: `200 {ok:true}`; `404 not_found` (no application for that user id, or no user).
- Audit: none.

## `GET /v1/models`

- Auth: bearer + device. Header `X-App-Version` required, numeric dotted (`/^\d+(\.\d+)*$/`).
- Errors: `403 bearer_required` (cookie session), `400 invalid_app_version`, `429 rate_limited` (per-device: more than 30 manifest fetches in the last hour).
- Response `200`, either `{ minAppVersion, updateRequired: true }` (app below `MIN_APP_VERSION`, no models) or `{ minAppVersion, models:[{ name, version, file, url, sha256, size, encrypted, key? }] }`.
- Audit: `models_fetched` per served call (including the `updateRequired` reply); `models_rate_limited` instead when blocked.
- Full semantics: [model-delivery.md](model-delivery.md).

## `GET /v1/models/:name/:version/blob`

- Auth: bearer + device. Optional `Range` header.
- Responses: `200` (whole object) or `206` (range) with `ETag: "<sha256>"`, `Accept-Ranges: bytes`, `Cache-Control: private, no-store`, `Content-Length`, and `Content-Range` on 206; `403 bearer_required`; `404 not_found` (no such row, external-URL row, deactivated row, or missing R2 object).
- Audit: `model_download` with `meta {name, version, rangeStart}`; also `model_download_flag` when more than 10 downloads of that model by that device in 24 h.

## Discrepancies with other docs

Code is authoritative. Differences found while writing these docs:

| Where | Says | Code does |
|---|---|---|
| `docs/LICENSING.md` 6.2 | `/v1/billing/webhook` exists; `/v1/me` returns entitlements and device count; `POST /v1/devices` takes `deviceId`; blob/beta/admin routes not listed | No billing route; `/v1/me` returns `{id,email,name,image,role,plan}`; body field is `id` and `arch` is required; blob and beta routes exist |
| `docs/LICENSING.md` 6.4 | `model_versions` "NOT BUILT"; audit kinds include `login` | Table and delivery are built (migration `0003`); no code writes a `login` audit row |
| `apps/api/README.md` blob bullet | 404 "if the row or its `r2Key` is missing" | Also 404 when the row is inactive or the R2 object is missing |
| `apps/api/README.md` beta status | `"pending" \| "invited" \| "declined"` | Nothing ever sets `declined`; only `pending` and `invited` occur |
| `apps/api/tests/oauth-flow.test.ts` header | refers to "The 6 mandatory checks" in the README | That section no longer exists in `apps/api/README.md` |
| `POST /v1/events` | (no doc) | `inserted` reports the request size, not rows newly inserted |
