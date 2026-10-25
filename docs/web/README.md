# Narrator web app (`apps/web`)

Index and quick start for `apps/web`, the Next 16 site at https://narrator.dineshwar.me: homepage, sign-in, account, the desktop sign-in hand-off, the closed-beta application with its admin review, and the privacy page.

## Key files

| Path | Role |
|---|---|
| `apps/web/package.json` | Scripts (`dev`, `build`, `typecheck`, `lint`, `test:e2e`) and deps (Next 16, React 19, Better Auth, Turnstile, Tailwind 4) |
| `apps/web/.env.example` | The two `NEXT_PUBLIC_*` values the app needs |
| `apps/web/app/` | All routes (Next app router) |
| `apps/web/services/auth-client.ts` | The one Better Auth client |
| `apps/web/AGENTS.md` | Warning that this Next version differs from training data; read `node_modules/next/dist/docs/` before changing framework-level code |
| `apps/api/README.md` | "Facts the other apps depend on": the API contract this app codes against |

## What the app is for

`apps/web` is the public face and the browser half of accounts. It has no database and no server code of its own: every route is a static page or client component, and every piece of data comes from the Worker API (`apps/api`, https://narrator-api.dineshwar.me) over `fetch`/Better Auth with cookies. The desktop app uses this site only as its browser login page (see [auth-flows.md](auth-flows.md)).

## The docs

| Doc | Covers |
|---|---|
| [architecture.md](architecture.md) | Directory layout, server vs client components, `lib/`, env vars, how the browser talks to the API (cookies, CORS, CSRF) |
| [routes.md](routes.md) | Every route: purpose, audience, data, API calls, states |
| [auth-flows.md](auth-flows.md) | Email code + Turnstile, Google, desktop OAuth resume, sign-out everywhere, account deletion (sequence diagrams) |
| [beta-and-admin.md](beta-and-admin.md) | The 10-question beta form, its submit contract, statuses, `/admin/beta` |
| [seo.md](seo.md) | robots, sitemap, metadata, JSON-LD, share image, guides, llms.txt, IndexNow, security.txt |
| [homepage.md](homepage.md) | `app/page.tsx`, `components/home/*`, `public/home/` assets |
| [styling.md](styling.md) | Tokens in `globals.css`, fonts, CSS modules, shadcn `components/ui`, relation to the desktop design language |
| [testing.md](testing.md) | Playwright: how it boots API + web, OTP from the wrangler log, rate-limit wait, per-test coverage, CI |
| [deployment.md](deployment.md) | Vercel project (Terraform), Ignored Build Step, env vars, forcing a build |

Repo-level docs: [../INFRA.md](../INFRA.md) (credentials, deploy runbook), [../HOMEPAGE.md](../HOMEPAGE.md) (homepage and beta design history), [../LICENSING.md](../LICENSING.md) (accounts and model delivery plan).

## Running locally

The web app needs the API running, because sign-in, account, beta and admin all call it.

```bash
# 1. API (terminal A). Local D1, seeded desktop OAuth client, dev server on :8787.
pnpm -C apps/api db:migrate:local && pnpm -C apps/api seed:client
pnpm -C apps/api dev            # wrangler dev; prints emailed OTPs to its console

# 2. Web (terminal B), on :3000
pnpm -C apps/web dev
```

`apps/web/.env.local` (git-ignored; copy `apps/web/.env.example`):

| Variable | Local value | Meaning |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | `http://localhost:8787` | API origin, inlined at build time |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | `1x00000000000000000000AA` | Cloudflare's always-pass Turnstile test key |

The API's `WEB_ORIGIN` in `apps/api/wrangler.toml` is `http://localhost:3000` by default, which is why the dev server is pinned to port 3000 (`next dev --port 3000`). Use `localhost`, not `127.0.0.1`: the API's CORS and Origin check compare against the exact string `http://localhost:3000`.

Without `RESEND_API_KEY` in `apps/api/.dev.vars`, the API does not send email; it logs `[dev] email OTP for <email>: <code>` to the wrangler console. That is where you read the sign-in code locally.

Checks: `pnpm -C apps/web typecheck && pnpm -C apps/web lint && pnpm -C apps/web test:e2e` (see [testing.md](testing.md)).

## Gotchas

- `NEXT_PUBLIC_*` values are inlined at build time. Changing them in Vercel needs a rebuild, not just a restart.
- Ports 3000 and 8787 are shared with Playwright; `reuseExistingServer` is on locally, so a stale dev server is reused by tests.
