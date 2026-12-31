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
| Account tokens (access + refresh, expiry) | new table `connection_credentials` (1:1), sealed with `sealSecret` + `encrypted` flag |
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

1. **Contracts + core.** types, spec registry, vault, `connections` / `connection_credentials` / `publications`
   tables + repositories, `service` against a **fake connector**, `tools/checks/connectors.check.ts` (schema
   completeness, credential round-trip, idempotent publish, refresh single-flight, error mapping).
2. **Auth + wizard.** auth strategies (manual token + oauth loopback + paste fallback), `connectors.*` router,
   generic wizard, Settings → Connectors. Verified with the fake connector end to end.
3. **Invoke + agent.** capability execution, progress subscription, publications UI, MCP tools from the registry.
4. **First real adapter: YouTube** — resumable upload + metadata update + thumbnail/captions/subtitles per plan 34,
   proving the mechanism. Instagram etc. are new folders after that.

## Not in v1

Scheduling/queue beyond passing `scheduledAt` to the platform, shared/multi-user connections, analytics pull-back,
OAuth through our own server (BYOK app credentials only), dedicated pipeline auto-publish — all behind the same
`service.invoke` seam.

## Open questions for the user

- Which platforms are the first two after YouTube? (Affects which auth strategy gets built in stage 2.)
- Do non-OAuth platforms that only offer a pasted access token count as v1? (Manual-token strategy covers them.)
