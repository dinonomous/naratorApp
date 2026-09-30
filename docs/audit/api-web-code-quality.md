# Code quality and maintainability audit: `apps/api` + `apps/web`

Date: 2026-09-30. Scope: `apps/api` (Worker, scripts, tests, migrations, wrangler config, deploy workflow) and `apps/web` (Next 16 app, e2e). Read-only review. Nothing was deployed and no production resource was touched.

Methods used: code-reviewer (universal + TypeScript rules), senior-backend (API design, data access, D1 limits), senior-frontend (RSC boundaries, a11y, SEO, bundle), and ponytail-audit (things to delete). Each claim below was checked against the code, and library claims against the installed `node_modules`.

Checks run:

| Check | Result |
|---|---|
| `pnpm -C apps/api typecheck` | clean |
| `pnpm -C apps/api test` | 54/54 pass (4 files, about 8s) |
| `pnpm -C apps/web lint` | clean |
| `pnpm -C apps/web typecheck` | **fails** with `TS5103 Invalid value for '--ignoreDeprecations'` (the known uncommitted change). With that value neutralised in a scratch tsconfig, the rest typechecks clean. |
| `pnpm outdated` (api, web) | only patch bumps (hono, next 16.3.7, resend, drizzle-orm 0.45.3); nothing is stale |
| D1 table-rebuild semantics | reproduced with `node:sqlite` (see A-4) |

## Summary

| Severity | New findings | Known, confirmed |
|---|---|---|
| Critical | 0 | 0 |
| High | 4 (A-1, A-2, A-3, A-4) | 0 |
| Medium | 9 (A-5 to A-10, W-1, W-2, W-3) | 4 (K-2, K-4, K-5, K-6) |
| Low | 21 (A-11 to A-21, W-4 to W-13) | 3 (K-3, K-7; K-1 is fixed) |
| Needs confirmation | 6 | |

Overall, the code is small, readable and unusually well commented. Validation is consistent and the auth primitives are done carefully. The risks sit at the platform edges:

- a D1 limit that the local simulator doesn't enforce (A-1);
- no persisted logs at all (A-2);
- an email path that fails silently (A-3);
- a migration pattern that would erase production data if it ever recurred on a parent table (A-4).

---

## Findings: `apps/api`

### A-1 (High): `POST /v1/events` exceeds D1's per-statement limits once a batch has more than 14 events

- **Where:** `apps/api/src/routes/events.ts:38-51` (one multi-row `insert().values([...])`), `apps/api/src/routes/events.ts:10-11` (`MAX_EVENTS_PER_BATCH = 200`, 8 KB props), `apps/desktop/main/features/account/telemetry.ts:19` (`BATCH_SIZE = 200`).
- **What's wrong:** D1 allows at most **100 bound parameters per query** and **100 KB of SQL text per statement** (Cloudflare D1 limits page, checked via context7). Drizzle emits one statement with 7 parameters per row. A 200-event batch binds 1,400 parameters, and 200 events with 8 KB props would be about 1.6 MB of SQL. Local miniflare/workerd doesn't enforce the 100-parameter cap, and the only events test sends 1 event (`apps/api/test/me.test.ts:234`), which is why CI is green.
- **Consequence:** in production, any batch of 15 or more events should fail with `too many SQL variables`, returned as a 500. The desktop stops on a non-2xx and retries the same batch on the next flush (`telemetry.ts:65,77`). So the outbox, and the `llm_calls` watermark (one chapter makes dozens of LLM calls), would stall permanently once 15 items queue up, and telemetry would stay dark.
- **Fix:** split the insert into chunks of at most 14 rows (7 columns x 14 = 98 parameters), run the chunks in one `db.batch([...])` (atomic in D1), and cap bytes per chunk against the 100 KB statement limit. Also lower the desktop `BATCH_SIZE`, and `MAX_EVENTS_PER_BATCH`, to something like 50. Add a test that posts 200 events. It still won't catch the cap locally, so assert the chunking directly.
- **Effort:** S. See Needs confirmation #5 for the one production check to run.

### A-2 (High): Nothing in production is observable after the fact

- **Where:** `apps/api/wrangler.toml` (no `[observability]` block, for either env), `apps/api/src/index.ts` (no `app.onError` / `app.notFound`), `docs/api/operations.md:127` ("read with `wrangler tail`").
- **What's wrong:** Workers Logs isn't enabled, so `console.*` output exists only while someone is running `wrangler tail`. Unhandled errors go to Hono's default handler, which logs to that same ephemeral console and returns `text/plain "Internal Server Error"`: no JSON error shape, no request id, no route, no user id. There's no error tracking and no alerting.
- **Consequence:** A-1, A-3 and K-5 (corrupt wrapped key) all fail invisibly. Nobody can answer "did sign-in fail for anyone yesterday?". Every incident has to be reproduced live.
- **Fix:** add `[observability] enabled = true` (plus `head_sampling_rate`) under both envs. Add `app.onError((err, c) => { console.error(JSON.stringify({ level: "error", reqId, path, userId, msg: err.message, stack })); return c.json({ error: "internal", reqId }, 500) })` and a JSON `app.notFound`. Log one structured line per 4xx/5xx from a tiny middleware, using `cf-ray` as the request id. Optionally add a Logpush/Tail Worker or Sentry later.
- **Effort:** S.

### A-3 (High): A failed OTP email is swallowed, and a missing key logs OTPs in production

- **Where:** `apps/api/src/auth.ts:79-91`.
- **What's wrong:**
  1. Resend v6 `emails.send` **returns** `{ data, error }` rather than throwing. `beta.ts:45-51` handles that correctly, but `auth.ts:85` discards the result. The `beta.ts:36-38` comment ("a failed OTP send should surface") describes behaviour that doesn't exist.
  2. When `RESEND_API_KEY` is empty, the code takes the dev branch and prints `email OTP for <email>: <code>` in production too. Nothing distinguishes dev from prod.
- **Consequence:** if Resend rejects a send (unverified domain, quota exhausted on the free tier's daily cap, invalid address), the user is told a code was sent and never gets it, and nothing is logged. That is the critical sign-in path, and it would be undiagnosable given A-2. A missing secret after a rotation would silently turn sign-in into "codes go to the log".
- **Fix:** `const { error } = await resend.emails.send(...); if (error) { console.error(...); throw new APIError("INTERNAL_SERVER_ERROR", ...) }`. Branch on an explicit `ENVIRONMENT`/`DEV_EMAIL_LOG` var instead of "key is empty", so production fails closed. The e2e suite depends on the log branch (W-9), so keep it opt-in for dev and tests.
- **Effort:** S.

### A-4 (High, latent): A drizzle table rebuild on D1 cascade-deletes child rows, and deploy applies it automatically

- **Where:** `apps/api/drizzle/0001_curved_shiva.sql:1` (the existing precedent), `.github/workflows/deploy-api.yml` ("Apply D1 migrations" runs on every push to `main` touching `apps/api/**`).
- **What's wrong:** for column changes SQLite can't `ALTER` (notNull, default, FK `onDelete`, type), drizzle-kit emits `PRAGMA foreign_keys=OFF; CREATE __new_x; INSERT ... SELECT; DROP TABLE x; RENAME`. D1 always enforces FKs and doesn't let a migration turn them off ("user queries cannot change this during a query or migration", D1 foreign-keys docs). SQLite's `DROP TABLE` does an implicit `DELETE` that **fires `ON DELETE CASCADE`**. I reproduced this with `node:sqlite`: a `user` parent with a cascading `session` child keeps 0 sessions after the drizzle-style rebuild, both with `foreign_keys=OFF` inside the transaction and with `PRAGMA defer_foreign_keys=ON` (D1's documented workaround, which defers checks but not actions).
- **Consequence:** migration 0001 already rebuilt `oauth_refresh_token`, which is the parent of `oauth_access_token.refresh_id` (cascade). That was harmless only because the database was empty. The same generated migration on `user` would delete every session, account, device, event, audit row, OAuth token and beta application in production, applied unreviewed by CI. The "expand-only" comment in `deploy-api.yml` is a convention with no check behind it. D1 Time Travel (7 days on the free plan, 30 on paid) is the only undo.
- **Fix:** add a CI step (in `ci.yml` and before the migrate step in `deploy-api.yml`) that fails when any *new* file in `apps/api/drizzle/*.sql` contains `DROP TABLE`, `PRAGMA foreign_keys` or `__new_`. Document the manual path: add a new column and backfill, never a rebuild of a referenced table. Optionally require the GitHub `production` environment to have a reviewer (Needs confirmation #6).
- **Effort:** S.

### A-5 (Medium): Better Auth is constructed and initialised on every request, including a D1 read

- **Where:** `apps/api/src/middleware.ts:60` (every `/v1` request, including bearer requests that never touch Better Auth), `apps/api/src/index.ts:18`.
- **What's wrong:** `betterAuth()` starts `initFn(options)` eagerly (`better-auth/dist/auth/base.mjs:9`). The oauth-provider plugin's `init` awaits `seedResources()` (`@better-auth/oauth-provider/dist/authorize-*.mjs:4407`), which runs an `oauthResource` `findOne` against D1. So each request pays full plugin setup CPU plus an extra D1 query. On the bearer path the instance is only needed on a JWKS cache miss. The init promise isn't awaited there, so an init failure becomes an unhandled rejection.
- **Consequence:** wasted CPU and one extra D1 query per request. That is material if the account is on the Workers Free 10 ms CPU limit (Needs confirmation #2), and it's noise in D1 metrics.
- **Fix:** memoise per isolate, for example `let auth: Auth | undefined; export const getAuth = (env: Env) => (auth ??= createAuth(env));`. Env is fixed for an isolate's lifetime. On the bearer path, call it lazily inside `fetchJwks` only.
- **Effort:** S.

### A-6 (Medium): Indexes are missing for queries that actually run

- **Where:** `apps/api/src/db/schema.ts` (the Better Auth tables), `apps/api/src/routes/models.ts:71-80` and `:156-166`.
- **What's wrong:**
  1. For the installed 1.7.6, Better Auth's own table definitions mark `session.userId`, `account.userId` and `verification.identifier` as `index: true` (`@better-auth/core/dist/db/get-tables.mjs:66,142,221`). The oauth-provider also indexes `clientId`/`userId`/`sessionId`/`refreshId`/`authorizationCodeId` on its token and consent tables. The hand-written schema reproduced the *fields* (README "Schema generation") but none of these indexes. `verification` is looked up by `identifier` on every OTP verify and OAuth state lookup. The ban hook and sign-out-everywhere delete tokens by `user_id`.
  2. `models.ts` counts `audit_log` rows by `(device_id, kind, at)`. The only composite index is `(user_id, kind, at)`, so both the manifest rate check and the download flag scan the whole, ever-growing `audit_log` on every call.
- **Consequence:** D1 bills rows read, and latency grows linearly with table size. `audit_log` never shrinks (A-11).
- **Fix:** add `eq(auditLog.userId, userId)` to both `models.ts` queries, which then use the existing index (zero-migration fix). Add one expand-only migration with the Better Auth indexes (`CREATE INDEX` is safe on D1). Swap `select id` + `.length` for `count()`.
- **Effort:** S.

### A-7 (Medium): Multi-statement writes aren't atomic, and one check-then-insert can 500

- **Where:**
  - `apps/api/src/routes/me.ts:38-52` (4 sequential writes);
  - `apps/api/src/routes/beta.ts:87-109` (select, then insert/update);
  - `apps/api/src/routes/beta.ts:160-167` (application status, then user role);
  - `apps/api/src/routes/devices.ts:112-147` (count, write, audit; the known device-limit race).
- **What's wrong:** each write is its own D1 round trip with no `db.batch`. The beta upsert is check-then-insert against a `UNIQUE(user_id)`.
- **Consequence:**
  - A double-submitted beta form races, and the second insert throws a unique-constraint error, returned as a 500.
  - A failure between the two invite writes leaves the status `invited` while the role is still `user`, and the tester can't register a device.
  - A partial sign-out-everywhere leaves some tokens alive.
- **Fix:**
  - `db.batch([...])` for sign-out-everywhere and invite (D1 batches are transactional).
  - `insert(...).onConflictDoUpdate({ target: betaApplications.userId, set: { answers, updatedAt } })` for the beta upsert. Read the prior status with `RETURNING` or keep the select for the email decision only.
  - For the device limit, a conditional `INSERT ... SELECT ... WHERE (SELECT count(*) ...) < 2` in one statement.
- **Effort:** S.

### A-8 (Medium): Removing an already-revoked device burns another swap slot

- **Where:** `apps/api/src/routes/devices.ts:98-128`, and the web trigger `apps/web/app/account/page.tsx:81` (see W-3).
- **What's wrong:** the handler checks ownership but not `revokedAt`. It re-sets `revokedAt` (overwriting the original timestamp) and writes another `device_removed` audit row, which is exactly what the 3-per-30-days swap limit counts.
- **Consequence:** a double click on "Remove" (the button has no pending state) uses 2 of the user's 3 monthly swaps. Retries from a flaky network do the same.
- **Fix:** `if (device.revokedAt) return c.json({ ok: true })` before the swap check, which makes the operation idempotent.
- **Effort:** S.

### A-9 (Medium): Deploy isn't gated on typecheck or CI, and there's no staging

- **Where:** `.github/workflows/deploy-api.yml`.
- **What's wrong:** on a push to `main`, deploy runs `vitest` (which strips types without checking them), applies remote migrations, then `wrangler deploy`. The `ci.yml` typecheck runs in parallel and doesn't block it. There's no preview or staging environment. The test step also depends on a local `.dev.vars` ("Using secrets defined in .dev.vars" in the test output), but CI never creates one for the API job.
- **Consequence:** a type error in a code path the tests don't exercise still ships. Combined with A-4, the whole production change path is automatic and unreviewed.
- **Fix:** add `pnpm -C apps/api typecheck` (and the A-4 guard) before migrate. Alternatively, trigger deploy with `workflow_run` on CI success. Consider `wrangler versions upload` plus a gradual deploy for rollback.
- **Effort:** S.

### A-10 (Medium): No retention or cleanup for tables that grow forever

- **Where:** `apps/api/src/db/schema.ts` (`audit_log`, `events`, `rate_limit`, `verification`, `session`, `oauth_*_token`). There's no `[triggers] crons` in `wrangler.toml`.
- **What's wrong:** every manifest fetch, blob range and country jump writes an `audit_log` row. Every telemetry event is kept. Expired sessions, tokens, verification rows and rate-limit buckets are never swept.
- **Consequence:** unbounded growth toward the D1 size cap (500 MB on free, 10 GB on paid). Scans get slower (A-6). Keeping IP addresses indefinitely also sits badly with the privacy page's "for security" framing.
- **Fix:** add a daily `scheduled()` handler that deletes expired auth rows and applies a retention window, for example audit 180 days and events 90 days, in `db.batch` chunks.
- **Effort:** M.

### A-11 (Low): Bearer tokens outlive a ban or an account deletion for up to 15 minutes

- **Where:** `apps/api/src/middleware.ts:63-88`, and the comment at `apps/api/src/routes/models.ts:11` ("requireUser already excludes banned users").
- **What's wrong:** the bearer path trusts the JWT alone. The ban hook deletes refresh tokens, but a live access token keeps working until it expires. After `DELETE /v1/me`, the same token reaching `POST /v1/devices` inserts a device for a non-existent user, which hits an FK violation and returns a 500.
- **Consequence:** there's a bounded window of model-key access after a ban, and the comment misleads readers into thinking otherwise.
- **Fix:** correct the comment. For `/v1/models` (the only key-bearing route), a single `select banned from user where id=?` closes the gap cheaply. In `POST /v1/devices`, return 401 when the user row is missing.
- **Effort:** S.

### A-12 (Low): Error surface is inconsistent

- **Where:** `apps/api/src/index.ts`, and the 429 responses in `middleware.ts` (rate limiter), `devices.ts` (`swap_limit`) and `models.ts` (`rate_limited`).
- **What's wrong:**
  - `/v1` errors are consistently `{ error: "snake_code" }`, which is good, but unknown routes return Hono's plain-text 404 and crashes return plain-text 500s.
  - No 429 sets a `Retry-After` header.
  - `invalid_body` never says which field failed, which makes client bugs slow to diagnose.
- **Fix:** JSON `notFound`/`onError` (see A-2), `Retry-After` on every 429, and optionally `details: z.flattenError(parsed.error).fieldErrors` on 400.
- **Effort:** S.

### A-13 (Low): Emails are sent inline, and re-invites re-send

- **Where:** `apps/api/src/routes/beta.ts:113,120,172`.
- **What's wrong:** up to two Resend round trips sit in the response path of `POST /v1/beta/applications`. The invite endpoint is documented as idempotent but sends "You're in" on every call.
- **Fix:** `c.executionCtx.waitUntil(sendOrLog(...))`, and send the invite email only when the status actually changed.
- **Effort:** S.

### A-14 (Low): `requireDevice` writes on every request, and country-jump audit rows repeat

- **Where:** `apps/api/src/middleware.ts:127-155`.
- **What's wrong:** `devices.lastSeen` is updated on every authenticated bearer call. While another device is active in a different country within the hour, every request inserts a new `country_jump` row.
- **Fix:** update only when `lastSeen` is more than 5 minutes old. Write `country_jump` only when this device's own `lastCountry` changes.
- **Effort:** S.

### A-15 (Low): The operator scripts have footguns

- **Where:** `apps/api/scripts/seed-client.ts:12`, `apps/api/scripts/publish-model.ts:153,199-221`.
- **What's wrong:**
  - With `--remote`, `seed-client` silently falls back to `API_ORIGIN=http://localhost:8787`. It would register a localhost resource in production, and the desktop would then get opaque tokens instead of JWTs.
  - `publish-model --deactivate` doesn't report 0 rows affected, so a typo "succeeds".
  - A duplicate `name@version` fails only at the final INSERT, after a full upload. That's the same root cause as the known orphan issue, K-7.
- **Fix:** require `API_ORIGIN` when `--remote` is set. Pass `--json` and check `changes` on deactivate. Pre-check `SELECT 1 FROM model_versions WHERE name=? AND version=?` before uploading.
- **Effort:** S.

### A-16 (Low): Contract doc drift

- **Where:** `apps/api/README.md` "Facts the other apps depend on", and `apps/api/test/oauth-flow.test.ts:1-4`.
- **What's wrong:** already listed in `docs/api/endpoints.md` "Discrepancies" but not fixed at the source:
  - the blob route's 404 also covers inactive rows;
  - the `declined` status is never set;
  - the test header cites a README section ("The 6 mandatory checks") that no longer exists.
  
  The device error codes the desktop maps (`device_limit` 409 with `devices`, `device_id_taken` 409, `device_unknown`/`device_revoked` 403, `swap_limit` 429 with `retryAfter`) aren't in the binding contract at all.
- **Fix:** update the README in the same PR as the code, and add the device codes.
- **Effort:** S.

### A-17 (Low): Version pinning is asymmetric for a hand-copied schema

- **Where:** `apps/api/package.json` and `apps/web/package.json`: `"better-auth": "^1.7.6"` next to `"@better-auth/oauth-provider": "1.7.6"`.
- **What's wrong:** `schema.ts` is hand-written against the exact 1.7.6 field set. A lockfile refresh can move `better-auth` to 1.8.x, which may add or rename fields, while the plugin stays pinned.
- **Fix:** pin `better-auth` exactly, as the plugin already is, and bump both together with a schema re-dump.
- **Effort:** S.

### A-18 (Low): No request body size limit

- **Where:** `apps/api/src/routes/*.ts` (`c.req.json()` everywhere).
- **What's wrong:** the full body is parsed before zod applies `max(200)` or `max(2000)`. Workers accept bodies up to 100 MB.
- **Fix:** `bodyLimit({ maxSize: 256 * 1024 })` from `hono/body-limit` on `/v1/*`.
- **Effort:** S.

### A-19 (Low): Config values aren't validated

- **Where:** `apps/api/src/routes/models.ts:22-30,87,104`.
- **What's wrong:** a non-numeric `MIN_APP_VERSION` makes `compareVersions` return `NaN`, so `updateRequired` never fires. A row with neither `r2Key` nor `url` returns `url: null` because of the non-null assertion `row.url!`. There's no DB `CHECK` behind it.
- **Fix:** validate env vars once, for example with a zod schema in the memoised `getAuth`/env helper. Add `CHECK ((r2_key IS NULL) <> (url IS NULL))` in the next migration.
- **Effort:** S.

### A-20 (Low): Things to delete or shrink (ponytail-audit)

- `shrink:` `base64ToBytes`/`bytesToBase64` (`models.ts:32-43`) can be replaced with `Buffer.from(b64, "base64")` / `.toString("base64")` (`nodejs_compat` is on). [apps/api/src/routes/models.ts]
- `delete:` the `oauth_resource` INSERT in `seed-client.ts`. `oauthProvider({ resources })` already seeds that row in insert-only mode at init (`seedResources`). Keep only the client and client-resource rows. [apps/api/scripts/seed-client.ts]
- `shrink:` `select({id}) ... .length` becomes `select({ n: count() })` in two places. [apps/api/src/routes/models.ts]
- `yagni:` `src/env.d.ts` only re-exports `Cloudflare.Env`. Use the global `Env` that `worker-configuration.d.ts` already declares. [apps/api/src/env.d.ts]
- `delete:` the duplicated `DELETE /v1/me` cascade test lives in both `me.test.ts:284` and `beta.test.ts:275`. Keep one and assert both tables in it. [apps/api/test]

Net: about -40 lines, -0 deps. The JWKS cache and forced-refetch throttle look like they could be replaced by `createRemoteJWKSet`, but they can't: the Worker would be fetching itself. It stays.

### A-21 (Low): Test gaps on critical paths

- **Where:** `apps/api/test/*`.
- **What's wrong:** the suite is strong (see Strengths), but these have no test:
  - an events batch larger than 1 (A-1);
  - a malformed or unsatisfiable `Range` (Needs confirmation #1);
  - removing an already-revoked device (A-8);
  - the idempotent re-register update path (`devices.ts:49-55`);
  - `country_jump`;
  - a failed OTP email (A-3);
  - concurrent beta submits (A-7).
  
  Also, `oauth-flow.test.ts` notes that D1 state leaks between files, so tests stay correct only by using random ids.
- **Fix:** add the cases above. They are small `SELF.fetch` tests.
- **Effort:** S to M.

---

## Findings: `apps/web`

### W-1 (Medium): Public pages have SEO and metadata gaps, and private pages are indexable

- **Where:** `apps/web/app/layout.tsx:17-20`, `apps/web/app/page.tsx:16-24`. There's no `app/robots.ts`, `app/sitemap.ts`, `app/icon.*` or `favicon.ico`, and `public/` holds only `home/`.
- **What's wrong:**
  - There's no `metadataBase`, no Open Graph or Twitter image, no title template, no favicon (every page 404s one), no robots file and no sitemap.
  - `/sign-in`, `/account`, `/consent` and `/desktop/signed-in` are `"use client"` page files, so they can't export `metadata`. They inherit the bare "Narrator" title and are indexable.
  - `/privacy` has no metadata of its own. Only `/admin/beta` sets `noindex`.
- **Consequence:** homepage links shared on YouTube, Discord or X unfurl with no image, and search results show the account and sign-in pages.
- **Fix:**
  - Add `metadataBase: new URL("https://narrator.dineshwar.me")` and a `title: { template: "%s · Narrator", default: "Narrator" }`.
  - Add an `opengraph-image` (a static file is fine: reuse `public/home/hero.jpg`), plus `app/icon.svg`, `robots.ts` (disallow `/account`, `/admin`, `/consent`, `/desktop`) and `sitemap.ts` (`/`, `/beta`, `/privacy`).
  - Give each client page a tiny server `page.tsx` that exports metadata and renders the client component, the same pattern `/beta` and `/admin/beta` already use.
- **Effort:** S.

### W-2 (Medium): The admin page fails silently and hides answers

- **Where:** `apps/web/app/admin/beta/AdminBeta.tsx:46-56,58-65,106-118`.
- **What's wrong:**
  1. The fetch has no `.catch`, so a network error or JSON failure leaves `state === "loading"`, which renders `null`: a blank page.
  2. `invite()` ignores a failed response. The button just re-enables with no message.
  3. The table never shows `method`, `genres` or `notes`, although the form collects them and `lib/beta.ts` exports `methodLabel` (which has no caller).
- **Consequence:** the reviewer can't see a third of each application (including free-text notes) outside the notification email, and failures look like "nothing happened".
- **Fix:** add a catch that sets the error state, surface invite errors inline, and add the three columns, or an expandable row for notes.
- **Effort:** S.

### W-3 (Medium): The account "Remove" button has no pending state or confirmation

- **Where:** `apps/web/app/account/page.tsx:32-45,81`.
- **What's wrong:** there's no busy flag or confirmation on a destructive action that is rate-limited per month. This is the trigger for A-8. The identical "Remove" labels also give screen-reader users no device context.
- **Fix:** disable while pending, add `aria-label={\`Remove ${d.name}\`}`, and add a confirmation. Fix A-8 server-side as well.
- **Effort:** S.

### W-4 (Low): No loading states, and no error or not-found boundaries

- **Where:** `apps/web/app/account/page.tsx:60`, `apps/web/app/admin/beta/AdminBeta.tsx:67`. There's no `error.tsx`, `not-found.tsx` or `global-error.tsx`.
- **What's wrong:** both pages render nothing while loading, so the user sees a blank white page on a slow API. Unbranded Next defaults handle 404s and crashes.
- **Fix:** add a one-line skeleton or "Loading..." paragraph, plus `app/not-found.tsx` and `app/error.tsx`.
- **Effort:** S.

### W-5 (Low): Homepage-only fonts load on every route

- **Where:** `apps/web/app/layout.tsx:14-15`.
- **What's wrong:** the comment calls Dela Gothic One and Geist Mono "homepage-only", but they're declared in the root layout, so `next/font` preloads them on `/sign-in`, `/account` and the rest.
- **Fix:** move those two into `app/page.tsx` (or a `(home)` layout) and apply their variables on the `.site` wrapper.
- **Effort:** S.

### W-6 (Low): Homepage media weight

- **Where:** `apps/web/public/home` (8.4 MB total), `apps/web/app/_home/media.tsx:67,100`.
- **What's wrong:**
  - Most assets are loaded well: posters and webp stills are small, `LoopVideo` uses `preload="none"`, videos play only while in view, and reduced motion is respected.
  - The hero `CaptionedPlayer` (`hero.mp4`, 1.55 MB) is in the viewport on load, so every visitor, mobile included, downloads it immediately.
  - The largest file is `app-chunk.mp4` (2.29 MB).
- **Fix:** ship a 480p mobile encode through `<source media>`, or skip autoplay when `navigator.connection?.saveData`. Re-encode `app-chunk.mp4`/`app-narration.mp4` at a lower bitrate. They are silent UI recordings, so about 500 KB each is realistic.
- **Effort:** S.

### W-7 (Low): API types are duplicated by hand with `as` casts

- **Where:** `apps/web/lib/beta.ts:10-44` (mirrors the zod schema in `apps/api/src/routes/beta.ts:15-33`), `apps/web/app/account/page.tsx:9-10`, `apps/web/app/admin/beta/AdminBeta.tsx:17-24`.
- **What's wrong:** the contract is maintained twice with no compile-time link. Responses are cast (`as { status: Status }`) rather than checked.
- **Fix:** export `type Answers = z.infer<typeof answerSchema>` and the route response types from `apps/api`, then type-import them (web already depends on the workspace). Alternatively, use Hono's RPC client `hc<AppType>`, which is already installed with `hono`, for end-to-end types with no new package.
- **Effort:** M.

### W-8 (Low): Build-time env isn't validated

- **Where:** `apps/web/app/account/page.tsx:7`, `apps/web/app/beta/BetaForm.tsx`, `apps/web/app/sign-in/page.tsx:154` (`NEXT_PUBLIC_TURNSTILE_SITE_KEY!`).
- **What's wrong:** a Vercel env missing `NEXT_PUBLIC_API_URL` builds fine and then fetches `undefined/v1/me`.
- **Fix:** throw in `next.config.ts` (or `lib/env.ts`) when either var is missing at build time.
- **Effort:** S.

### W-9 (Low): e2e is slow and depends on external services

- **Where:** `apps/web/e2e/otp.ts:24-65`, `apps/web/playwright.config.ts`.
- **What's wrong:**
  - Tests need live `challenges.cloudflare.com` (Turnstile's always-pass key still round-trips).
  - They poll `wrangler d1 execute` subprocesses to wait out real 60-second rate-limit windows.
  - They read OTPs from the log file that A-3's production-unsafe branch writes.
- **Consequence:** CI time in minutes, flakes whenever Cloudflare's challenge CDN hiccups, and the test harness depends on the code path A-3 asks you to lock down.
- **Fix:**
  - Give the dev/test env an explicit `DEV_EMAIL_LOG=true` (see A-3) and a higher `emailOTP({ rateLimit })` set from a var.
  - Stub Turnstile in the page with `page.route("https://challenges.cloudflare.com/**", ...)` plus the dummy token that the server's test secret accepts.
- **Effort:** M.

### W-10 (Low): Accessibility nits

- **Where:**
  - `apps/web/app/account/page.tsx:73` and `apps/web/app/consent/page.tsx:295`: error `<p>` without `role="alert"`;
  - `AdminBeta.tsx`: repeated "Invite" names, and the table has no `<caption>`;
  - `apps/web/app/beta/BetaForm.tsx` (`aside aria-live="polite"`): announces every narrator quip after each answer, which is noisy for screen-reader users.
- **What's good:** the sign-in and beta forms use labels, `role="alert"`, focus management and keyboard shortcuts. The narrator tabs follow the WAI tabs pattern.
- **Fix:** add the roles and labels. Consider `aria-live="off"` on the quip, since the question itself is announced.
- **Effort:** S.

### W-11 (Low): No security headers on the web app

- **Where:** `apps/web/next.config.ts` (empty).
- **What's wrong:** there's no `frame-ancestors`/`X-Frame-Options`, CSP or `Referrer-Policy`, so `/account` (sign out everywhere, delete account) can be framed. This belongs to the security audit and is noted here for completeness.
- **Fix:** add `headers()` with at least `X-Frame-Options: DENY` and `Referrer-Policy: strict-origin-when-cross-origin`.
- **Effort:** S.

### W-12 (Low): `BetaForm.tsx` is one 921-line client component

- **Where:** `apps/web/app/beta/BetaForm.tsx`.
- **What's wrong:** `pick`, `isSelected` and `fieldIsEmpty` are three parallel switches over the same seven fields (the comment explains why the typed union prevents a keyed write). The narration copy, step machine and render all live in one file.
- **Fix (ponytail `shrink:`):** a single `get(field)` accessor returning `string | string[] | null` collapses `isSelected` and `fieldIsEmpty` into one-liners. Move `caption()`/`summary()` copy into `beta-copy.ts`. Leave the rest alone; it's tested and it works.
- **Effort:** M.

### W-13 (Low): Small `/sign-in` UX gaps

- **Where:** `apps/web/app/sign-in/page.tsx`.
- **What's wrong:** an already signed-in visitor gets the form again. The OTP step has no "use a different email" or "resend" link, although the beta form has both.
- **Fix:** check `authClient.useSession()` and redirect to `/account` when there's no pending `oauth_query`. Add back and resend links.
- **Effort:** S.

---

## Known issues: confirmed

| Id | Issue | Status | Severity |
|---|---|---|---|
| K-1 | Re-registering your own revoked device | **Fixed** in 67ce1d0. `apps/api/src/routes/devices.ts:56-87` un-revokes it and still counts it toward the limit, tested at `apps/api/test/me.test.ts:135-180`. | none |
| K-2 | Device limit is check-then-insert | Confirmed: `devices.ts:59-87`, count then write with no batch. Two parallel registrations can create 3 devices. Fix is in A-7. | Medium |
| K-3 | `/v1/events` `inserted` count is wrong | Confirmed: `events.ts:53` returns `parsed.data.length`, ignoring `onConflictDoNothing`. Use `.returning({ id })` and count it. A-1 matters far more on the same line. | Low |
| K-4 | One corrupt `wrapped_key` 500s the manifest | Confirmed: `models.ts:99-110`. One `crypto.subtle.decrypt` rejection fails the `Promise.all` for every model, with Hono's plain-text 500 and no log (A-2). Wrap each unwrap, omit and log the bad row. | Medium |
| K-5 | Account page ignores API errors | Confirmed: `apps/web/app/account/page.tsx:19-30,47-58`. A non-401 error on `/v1/me` goes through `setMe(errorBody)` and renders `undefined`. `/v1/devices` failures crash on `body.devices`. "Delete account" and "Sign out everywhere" redirect even when the request failed, so the user believes the account is gone when it isn't. | Medium |
| K-6 | `apps/web/tsconfig.json` has an invalid `ignoreDeprecations: "6.0"` | Confirmed: `pnpm -C apps/web typecheck` fails with TS5103 under the installed TypeScript 5.9.3, so the web CI typecheck step fails if this is committed. Remove the line. (`baseUrl` is only deprecated in TS 6. When moving to TS 6/7, drop `baseUrl` instead; `paths` works without it.) | Medium |
| K-7 | `publish-model` uploads before inserting (orphans) | Confirmed: `scripts/publish-model.ts:204-221`. A duplicate `name@version` hits the same path (A-15). Insert an `active=0` row first, upload, then flip to `active=1`. | Low |

---

## Needs confirmation

1. **Malformed or unsatisfiable `Range` on the blob route** (`apps/api/src/routes/models.ts:140`). `MODELS.get(key, { range: headers })` may throw on `bytes=abc` or a range beyond the object, rather than returning `null`, which would give an unhandled 500 instead of 416 or 200. Test it with one `SELF.fetch` against the local R2.
2. **Workers plan.** If `narator-api` is on Workers Free (10 ms CPU per request), A-5's per-request Better Auth init plus Ed25519 verification is worth measuring (`wrangler tail` shows `cpuTime` once A-2 is on).
3. **Cookie refresh through `/v1`.** `requireUser` calls `auth.api.getSession({ headers })` without `returnHeaders`. When Better Auth extends a session (after `updateAge`), the refreshed `Set-Cookie` is dropped. A user who only visits `/account` may be signed out at the browser cookie's original expiry despite activity.
4. **`workers_dev` in production.** `[env.production]` sets a custom-domain route but doesn't set `workers_dev = false`. Check whether `narator-api-production.<acct>.workers.dev` also serves the API. Harmless for tokens (issuer/audience mismatch), but it's an unintended second origin.
5. **A-1 in production.** `wrangler d1 execute narator --remote --env production --command "select count(*), max(received_at) from events"`, compared against the number of desktop sessions, or `wrangler tail` for `too many SQL variables` during a desktop flush. Read-only, so safe to run.
6. **GitHub `production` environment protection.** Whether `deploy-api.yml`'s `environment: production` requires a reviewer decides how much A-4 and A-9 matter.

---

## What's done well

- **Small and legible.** The API is about 700 lines of source. Every non-obvious choice has a one-line "why" comment (the JWKS forced-refetch throttle, the manual CSRF check, the bearer-only keys, loopback any-port). New engineers can follow it.
- **Validation at every body boundary.** `zod` `.strict()` on the beta answers (unknown keys rejected, so the email can't be spoofed). UUID and length caps on device and event ids. `X-App-Version` shape checked. The `/v1` error shape `{ error: "snake_code" }` is consistent.
- **Auth primitives done carefully.** JWT verification pins `alg`, `iss`, `aud` and clock tolerance. A forged `kid` can't buy an unauthenticated D1 read per request. Refresh reuse detection has a 30-second grace. The ban hook revokes OAuth tokens, which `banUser` alone doesn't. The closed-beta gate sits on the one route that leads to keys.
- **Model delivery.** R2 bodies are streamed with correct `206`/`Content-Range` (including suffix ranges, which are tested). Keys are unwrapped with WebCrypto and never reach a cookie session. Versions are compared numerically, which is tested.
- **Idempotent telemetry.** Events use client-generated UUIDs with `onConflictDoNothing`, and the desktop only advances its watermark after a 2xx.
- **Tests that exercise the real thing.** `@cloudflare/vitest-pool-workers` runs against real D1, R2 and the rate-limit binding. `oauth-flow.test.ts` runs the full PKCE loopback flow, refresh rotation and ban lifecycle. The web e2e drives the **real desktop `oauth.ts` module** end to end, a cross-app contract test most projects don't have. The rate-limit wait polls the actual bucket instead of sleeping.
- **Migration hygiene basics.** Every migration has its drizzle snapshot, and the journal is linear. The expand-only rule is written where it matters (the deploy workflow), though it isn't enforced (A-4).
- **Web.** The homepage is server components with small client islands (`media.tsx`, `HeroStage`, `NarratorTabs`). `next/image` is used where it helps. `prefers-reduced-motion` is honoured. The tabs are keyboard-accessible. `safeHref` plus no `dangerouslySetInnerHTML` protects the admin view from applicant-supplied links. The beta form handles 401 mid-flow by sending the user back to sign-in with the answers kept. Lint is clean.
- **Documentation.** `docs/api/*` and `docs/web/*` are thorough and include an honest discrepancy table.

---

## Top 10 improvements by value

| # | Change | Fixes | Effort |
|---|---|---|---|
| 1 | Chunk the events insert (at most 14 rows per statement, in one `db.batch`) and lower the batch sizes | A-1 (telemetry likely dead in production) | S |
| 2 | Turn on Workers Logs, and add a JSON `onError`/`notFound` with `cf-ray` request ids and one structured line per 4xx/5xx | A-2, A-12, and makes K-4/A-3 visible | S |
| 3 | Check Resend's `{ error }` in the OTP sender, and gate the log-the-OTP branch on an explicit dev var | A-3, W-9 coupling | S |
| 4 | CI guard that fails on `DROP TABLE`/`PRAGMA foreign_keys`/`__new_` in new API migrations; typecheck before deploy | A-4, A-9 | S |
| 5 | Memoise `createAuth` per isolate, lazily on the bearer path | A-5 | S |
| 6 | Add `userId` to the two `audit_log` count queries, plus one migration with Better Auth's declared indexes | A-6 | S |
| 7 | `db.batch` for sign-out-everywhere and invite; `onConflictDoUpdate` for the beta upsert; a single-statement conditional device insert | A-7, K-2 | S |
| 8 | Make device removal idempotent, and disable "Remove" while pending | A-8, W-3 | S |
| 9 | Account and admin pages: catch errors, show loading, check `res.ok` before redirecting after delete or sign-out; show method, genres and notes to admins | K-5, W-2, W-4 | S |
| 10 | Web metadata basics: `metadataBase`, OG image, icon, `robots.ts`/`sitemap.ts`, server wrappers with titles and `noindex` for client pages; drop the invalid `ignoreDeprecations` | W-1, K-6 | S |

After these, the next tier is retention cron (A-10), shared API types via `z.infer`/`hc` (W-7), and a lighter hero encode (W-6).
