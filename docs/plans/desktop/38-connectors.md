# 38 — Connectors: one mechanism for social platforms (BYOK, local, agent-callable)

**Status:** planned 2026-12-31. Nothing built. Generalises [34](34-youtube-publishing.md): 34's YouTube flow
(desktop-direct, PKCE + loopback, resumable upload, `youtube_uploads`) becomes the first adapter under this
mechanism, and its per-platform tables/queue are replaced by the generic ones here.

## What this is

A connector layer for platforms the user posts to (YouTube, Instagram, …) where:

- **All local, BYO credentials.** The user's own developer-app keys and their own account tokens; no Narrator
  server in the path.
- **Full automation.** Upload, title, description, metadata and status are capabilities callable from the app,
  from an MCP agent, and later from an auto-publish toggle — one path, not a UI-only feature.
- **Generic first.** The mechanism is built and proved against a fake connector before any platform's quirks
  are allowed in. A platform is a folder, not a branch.

## The split: spec (data) · adapter (code) · service (policy)

Same shape as `features/tts/engines/<id>/` (spec + engine + renderer editor).

| Layer | What it is | Where |
|---|---|---|
| **Spec** | Import-free data: id, label, auth kind, app-credential fields, setup steps, capabilities with zod input/output | `main/features/connectors/platforms/<id>/spec.ts` |
| **Adapter** | The only platform-specific code: HTTP calls per capability, token refresh details | `.../platforms/<id>/adapter.ts` |
| **Service** | Platform-agnostic policy: validate → ensure credential → record publication → invoke adapter → map errors, retry, progress | `main/features/connectors/service.ts` |

The spec is import-free, so one source of truth feeds the BE registry, the FE wizard/forms (the renderer already
value-imports main specs via `~/`), and MCP tool registration. The registry uses `satisfies`, so a platform with a
spec but no adapter (or the reverse) is a compile error.

```
main/features/connectors/
  types.ts        ConnectorSpec, Capability, Connection, ConnectorAdapter, AuthStrategy,
                  ConnectorError kinds (reauth | quota | rate | rejected | network | unsupported)
  specs.ts        PLATFORMS: id -> spec (like tts ENGINE_SPECS)
  platforms/<id>/ spec.ts + adapter.ts
  auth/           shared strategies, implemented once: manual-token, oauth-loopback (PKCE +
                  127.0.0.1, cf. features/account/oauth.ts), paste-code fallback for platforms
                  that can't loopback. A platform picks one; it writes no OAuth code.
  transport.ts    one HTTP layer on shared/remote/call mechanics (timeout + Stop, retry, 429
                  cooldown, typed errors) + bearer injection + resumable upload sessions.
                  Adapters never call raw fetch.
  vault.ts        seal/open via shared/settings/secrets; never returns a token to the renderer
  service.ts      the only way anything has an effect (below)
  router.ts       connectors.* tRPC
  mcp/tools/connectors.ts  thin tools over the tRPC procedures via the existing caller() bridge
```

## Capabilities are the universal contract

Generic names, platform-agnostic meaning; a connector declares only the ones it supports:

`validateConnection`, `listTargets` (channel/page/account to post as), `publishVideo` (title, description, tags,
visibility, scheduledAt, asset ref), `updateMetadata` (remote id + changed fields), `getPublication`, `deletePublication`.

Input/output zod schemas live on the capability in the spec. One generic surface, no per-platform routers/forms:

- **FE** renders a form from the capability schema and a picker from the app's own outputs (video, thumbnail,
  description/title default to the video's stored metadata, so upload is a prefilled confirmation).
- **Agent** gets typed MCP tools generated from the registry (or a generic `connector_invoke`), with the
  capability list in the description.
- **Adapters** receive validated input and return normalized output (`remoteId`, `url`, `status`).

Publishing is a distribution action, **not** a pipeline stage. A per-series auto-publish toggle later is just
another caller of `service.invoke` — no second path.

## Single execution path

```
UI / MCP / future auto-publish
  └─ tRPC connectors.invoke(connectionId, capability, input)
       └─ service.invoke
            1. validate input against the spec
            2. load connection + sealed credential; refresh if expiring (single-flight)
            3. insert publication row (idempotency key from caller/target)
            4. adapter call; progress streamed over a tRPC subscription
            5. write status/result/error back; auth failures mark needs_reauth
```

Two credential layers, both user-supplied:

- **App credentials** — the user's own developer-app client id/secret/API key per platform
  (`app_settings` key `connectorApp.<id>`, sealed).
- **Account credential** — the token the platform issues for one authorised account/channel, per connection.

One user can hold several connections per platform (two channels). Targets come from `listTargets` live; not stored.

## What is stored where

| Data | Place |
|---|---|
| Connections (connector id, label, remote account id, scopes, `active/needs_reauth/disabled`, timestamps) | new table `connections` — metadata only |
| Account refresh token | `app_settings` key `connectorCredential.<id>` — same sealed `app_settings` path as BYOK provider keys (`shared/settings/secrets.ts`). Access tokens are memory-only (tokens.ts) |
| Platform app credentials | `app_settings` key `connectorApp.<id>` (sealed), like `apiKey.<provider>` |
| Publications (connection, capability, subject e.g. series/chapter/range/asset, payload snapshot, remote id/url, status, error, idempotency key, timestamps) | new table `publications` — the job record and the "already uploaded / update later" ledger |
| Media | existing assets / rendered files — adapters take local file paths, no copies in the DB |
| Wizard progress | transient UI state; each step persists what it produced, so refresh/resume works without a wizard table |

Secrets never cross to the renderer (status + masked label only); all network and token handling stays in main.
Disconnect deletes the sealed rows and best-effort revokes. Same safeStorage honesty as provider keys on Linux.

## FE: one generic guide, one generic form

`renderer/components/connectors/`:

- Settings → Connectors: platform cards (connected / not), connection cards with status, re-auth and disconnect.
- `wizard/ConnectionWizard.tsx` — a stepper rendered from the spec's `setupSteps`:
  1. **Create your app** — inline instructions + console link, fields from the spec, validates what it can.
  2. **Authorize** — starts auth in main, opens the system browser; loopback completes or a paste field appears;
     shows the account found.
  3. **Pick target** (when needed) — results of `listTargets`.
  4. **Verify** — `validateConnection`, shows the fetched account name; done.
- A spec may point at an optional per-connector React component for a truly odd step (same slot pattern as voice
  engine editors); everything standard stays data-driven.
- `CapabilityForm.tsx` — publish/update forms from capability schemas using the app's existing asset pickers.

## Stability rules

- No platform code outside its folder; the service never branches on connector id.
- Retry only where safe: reads/status and resumable upload chunks. Publish uses an idempotency key + the
  `publications` row so a crash or retry cannot double-post.
- Auth failures mark `needs_reauth` with one clear action; other errors are typed and shown, never swallowed.
- Version the capability schemas; adapters absorb remote API changes inside their folder.

## Stages

1. **Contracts + core.** types, spec registry, vault, `connections` / `publications` tables + repositories
   (secrets go through the shared sealed-settings path), `service` against a **fake connector**,
   `tools/checks/connectors.check.ts` (schema completeness, credential round-trip, idempotent publish, refresh
   single-flight, error mapping).
2. **Auth + wizard.** auth strategies (manual token + oauth loopback + paste fallback), `connectors.*` router,
   generic wizard, Settings → Connectors. Verified with the fake connector end to end.
3. **Invoke + agent.** capability execution, progress subscription, publications UI, MCP tools from the registry.
4. **First real adapter: YouTube** — resumable upload + metadata update + thumbnail/captions/subtitles per plan 34,
   proving the mechanism. API facts, quota, errors and auth notes: [38-youtube-reference.md](38-youtube-reference.md).
   Instagram etc. are new folders after that.

## Not in v1

Scheduling/queue beyond passing `scheduledAt` to the platform, shared/multi-user connections, analytics pull-back,
OAuth through our own server (BYOK app credentials only), dedicated pipeline auto-publish — all behind the same
`service.invoke` seam.

## Open questions for the user

- Which platforms are the first two after YouTube? (Affects which auth strategy gets built in stage 2.)
- Do non-OAuth platforms that only offer a pasted access token count as v1? (Manual-token strategy covers them.)
- **Shipped app credentials vs BYO app credentials.** Most consumer apps ship their own OAuth client ID (users just
  click "Sign in with Google"); users creating their own Google Cloud project is a developer/self-host pattern.
  The connector spec already supports either — `appCredentialFields` can be pre-filled by the app (or left empty
  for power users to override). Shipping a default client for YouTube needs Google OAuth verification + the
  YouTube API compliance audit, and puts all users on one project's quota (100 uploads/day + 10,000 units/day
  before extension). Recommendation: ship a default app for mainstream platforms, keep the fields overridable;
  BYO-project only as the fallback (e.g. local-only / unverified builds).

## Status (2026-12-31) — what is built, what is not

Built and green (`pnpm typecheck`, `lint`, `check`):

- Core mechanism: `main/features/connectors/` (types, spec registry, token manager, pure `runCapability`
  orchestration, loopback OAuth, vault, service, tRPC router), tables `connections` / `publications`
  (migration `0019_neat_vance_astro.sql`), repositories. Secrets use the shared sealed `app_settings` helpers
  (same path as BYOK provider keys): app credentials under `connectorApp.<id>`, refresh tokens under
  `connectorCredential.<id>`; access tokens live in memory only (TokenManager cache, seeded after OAuth).
- YouTube adapter: `validateConnection`, `listTargets`, `publishVideo` (resumable upload), `updateMetadata`
  (read-then-write), `getPublication`, `deletePublication`; title/description/tags/size validators and error→kind
  classification. Spec-driven Settings → Connectors: compact cards + a re-openable setup **walkthrough dialog**
  (guide → credential fields with shared validation → OAuth connect → live `validateConnection` verify) and a quick
  edit-credentials dialog sharing the same fields/validation/save path; disconnect/reconnect. App-credential fields
  carry optional regex validation (e.g. Google OAuth client ID shape) enforced on both FE and BE. Connect is
  non-blocking: main returns the authorize URL immediately, opens it in the default browser, and the walkthrough
  shows **Copy link** / **Open** while it polls `connectStatus`; the walkthrough cannot be dismissed by Escape/outside
  click, and closing/Cancel while waiting asks to confirm ("the browser page will expire") then aborts the loopback
  listener; the listener also self-closes after 60 s. After the callback the browser
  redirects to the same web "signed-in / return to app" page account login uses. `DialogOverlay`/`DialogContent`
  now forward refs (fixes the Radix "Function components cannot be given refs" warning).
- MCP tools: `list_connections` plus one tool per connector capability generated from the specs
  (`connector_youtube_publish_video`, …), with `kind` derived from the capability (`read` / `write` /
  `destructive` via `destructive: true`); `tools/checks/connectors.check.ts`.

Not done yet (deliberate shortcuts are marked `shortcut:` in code):

- **UI for capabilities** — only the connection wizard exists; publishing/metadata changes go through
  `connectors.invoke` (tRPC/MCP/agent). No prefilled publish form, file/asset picker, or upload progress UI.
- **Cross-restart resume** — resumable upload survives dropped chunks within one run, but the session URI /
  bytes sent are not persisted on the `publications` row; an app restart starts the upload over.
- **Publication status UI / job list** — `publications` is written but not listed in the renderer.
- **Auto-publish** — no pipeline stage or per-series toggle; callers are UI/MCP only.
- **YouTube extras** — no thumbnail upload, captions, playlists, processing-status polling, or quota estimate UI
  (plan 34's Publish dialog features); capabilities list currently has only the six above.
- **Auth strategies** — only `oauth-loopback` is wired; `manual-token` (and a paste-code OAuth fallback) are
  types + spec data only, `connect` refuses them.
- **Shipped default app credentials** — not built; the wizard expects the user's own client id today.
- **Duplicate connect while one is pending** — not guarded; two quick clicks open two loopback servers.
- **Not live-tested** — no real Google OAuth/upload was run (needs a Cloud project/client); optional
  `client_secret` exchange path unverified; tags/description limit counting checked against docs, not live API.
- **Other platforms** — Instagram etc. not started.
- **Verification/compliance pages** — privacy policy/ToS YouTube section and `youtube-connected` web page from
  plan 34 are untouched.

## YouTube page & publishing layer (built 2026-12-31)

- Sidebar **YouTube** entry (bottom, above the profile) driven by `connectors.events`; visible while an active YouTube connection exists.
- `/youtube` page (`renderer/pages/youtube.tsx` + `components/publishing/`): Uploads tab (queue, drafts, failures, progress via `publish.events` subscription, cancel/retry/remove/open), Videos tab (cached channel videos, edit metadata, delete with confirm, search), Playlists tab (cached playlists, many-to-many series links, names stay independent).
- Cache in SQLite (`connector_cache` / `connector_syncs`, 10-min TTL, stale-while-revalidate, manual Refresh, invalidated after upload/update/delete) — not localStorage. New YouTube capabilities: `listVideos` (newest 200 docs shortcut), `listPlaylists`, `addToPlaylist`.
- Publishing tables: `series_playlists`, `publish_defaults` (series + kind templates/defaults), `upload_jobs` (draft/queued/uploading/done/failed with steps). Serialized upload worker resumes queued jobs at startup, marks interrupted in-flight uploads failed; retry after upload success skips the upload and only finishes failed playlist steps; injects app uploads through the guarded connector capabilities (publications ledger + idempotency).
- Composer (`ComposerDialog`) prefills from series defaults, edits every field, picks playlists, save draft / queue upload, optional "save tags, visibility & playlists as default". Agent tools: `list_upload_sources`, `list_upload_jobs`, `get_publish_defaults`, `set_publish_defaults`, `create_upload_draft`, `update_upload_draft`, `enqueue_upload`.
- Checks: `publishing.check.ts` (templates/default merge), `publishingDb.check.ts` (cache/sync/defaults/links/jobs against real migrations).

Range uploads & captions (added 2027-01-01): each rendered range card has an **Upload** button opening the same composer locked to that range; its description is prefilled with YouTube chapter timestamps derived from measured chapter/intro video lengths (`features/video/rangeTiming.ts`, shared with the SRT export), and linked playlists for the series are preselected (plain upload when none linked). Upload jobs carry `upload_captions`; the serialized worker generates the SRT from the same measured timing and uploads it via the YouTube `uploadCaption` capability (idempotent on language+name), then adds playlists — retries skip finished steps. MCP publishing tools accept partial metadata (`create_upload_draft` can be called with just connection+source and fills title/description/sections/playlists/captions from defaults); existing MCP range tools (`list_ranges`, `create_range`, `render_range`, `update_range`) plus `list_upload_sources` → `create_upload_draft` → `enqueue_upload` cover range creation → upload end to end.

AI metadata autofill (added 2027-01-01): **Autofill with AI** in the upload composer (and MCP `autofill_upload_metadata`) generates title (series name required, matched to the series' established pattern), description (hook first lines, same series voice/boilerplate, range chapter timestamps verified present) and tags (reuses the series' existing tags) using `general` slot model. Prompt lives in `features/publishing/prompts/metadata.ts` with research-based rules; references the series' previous uploads for consistency; a hidden-behind-"Ask for changes…" user message overrides the style for that run. Title fallback guarantees the series name; chapter block is appended if the model drops it.

Still open for publishing: thumbnail upload to YouTube (multiple variants/hooks later); playlist creation from the page; cross-restart resumable upload (in-flight uploads fail on quit today); drag/reorder queue; per-series defaults UI in series Settings (composer "save as default" + MCP edit exist); refresh of cached data while page open only after actions/done events; playlist-item browsing not shown; caption language/name fixed to `en` / `English`.

## Security audit (2026-12-31)

Fixed after review: idempotency keys are scoped by connection+capability; the resumable upload session URL is
validated (https, `*.googleapis.com`) before any bearer/bytes are sent and adapter fetch calls disable redirects;
`publishVideo.videoPath` must resolve (realpath) inside the app storage root, so an agent cannot upload arbitrary
local files or follow a symlink out; short file reads during chunking fail loudly; upload rejects files over
YouTube's 256 GiB limit; `scheduledAt` must parse as a date; the UI warns when the OS keyring is unavailable and
secrets are stored as plaintext. Secrets now reuse the BYOK sealed-settings helpers (shared/settings/secrets.ts) and
the app_settings storage path; access tokens are memory-only (legacy persisted access tokens are scrubbed on load);
changing or clearing app credentials drops cached tokens and marks that platform's connections `needs_reauth`;
disconnect forgets the cached token and deletes the sealed credential; MCP exposes one typed tool per capability with
its real `read`/`write`/`destructive` kind (deletePublication is destructive).

Known remaining risks (accepted or deferred): `publications` rows cascade-delete on disconnect (publish history lost);
`youtube.force-ssl` is broad (manage/delete/comments); no single upload lock / cross-restart resume; default
idempotency keys are random (callers/agents must reuse a key to avoid double-publishing); `videos.update` is
read-then-write (concurrent edits can race); tRPC/middleware logs inputs (title/description truncated, clientSecret
redacted, clientId is public).
