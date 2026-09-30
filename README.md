# Narrator

Turns manhwa / webtoon chapters into narrated recap videos. A desktop app does the work locally
(panel detection, vision, narration, TTS, music, video). A small backend handles accounts, the
closed beta, usage analytics and encrypted model delivery.

**Live:** web at https://narrator.dineshwar.me, API at https://narrator-api.dineshwar.me.
Closed beta: people apply at `/beta`, and an admin approves them at `/admin/beta`.

## Apps

| Path | What | Stack | Deploys to |
|---|---|---|---|
| `apps/desktop/` | The product: the chapter pipeline and editor | Nextron (Electron 35 + Next 14), TypeScript, tRPC, SQLite (better-sqlite3 + Drizzle), local ONNX (onnxruntime-node), LangChain, ffmpeg, Tailwind v4 + shadcn/ui | electron-builder installers (not published yet) |
| `apps/api/` | Accounts, devices, beta gate, events, model manifest and downloads | Cloudflare Worker, Hono, Better Auth 1.7 (OAuth 2.1 + PKCE, EdDSA JWT), D1 + Drizzle, R2 | `deploy-api.yml` (GitHub Actions, wrangler) on push to `main` |
| `apps/web/` | Homepage, sign-in, account, beta apply/admin, privacy | Next 16, Better Auth client, Turnstile | Vercel, git integration, on push to `main` |
| `infra/` | DNS (`narrator*` names only), D1, R2, Turnstile, the Vercel project | Terraform, state in HCP Terraform | `terraform apply` by hand (see docs/INFRA.md) |

A pnpm workspace with one lockfile at the root. CI (`.github/workflows/ci.yml`) runs every app's checks on
each push and PR.

## Run locally

```bash
pnpm install
pnpm dev                      # desktop app (renderer :8888, CDP :5858)
pnpm -C apps/api dev          # API on :8787 (wrangler dev, local D1 and R2 in apps/api/.wrangler)
pnpm -C apps/web dev          # web on :3000
```

- The desktop runs without the API by default.
  - `NARATOR_AUTH=on` in `apps/desktop/.env` turns on sign-in.
  - `NARATOR_MODELS=remote` turns on model downloads.
- Local API secrets go in `apps/api/.dev.vars` (copy `.dev.vars.example`).
- Local web settings go in `apps/web/.env.local`.
- Sign-in codes print in the wrangler terminal while `RESEND_API_KEY` is empty.

## Checks

```bash
pnpm typecheck && pnpm check && pnpm lint                          # desktop
pnpm -C apps/api typecheck && pnpm -C apps/api test                # api (vitest, real local D1)
pnpm -C apps/web typecheck && pnpm -C apps/web lint && pnpm -C apps/web test:e2e   # web (Playwright)
terraform -chdir=infra fmt -check -recursive                       # infra
```

## Docs

| Doc | Covers |
|---|---|
| `CLAUDE.md` | How the code is laid out and the rules for changing it (also read by AI agents; `AGENTS.md` links to it) |
| `docs/INFRA.md` | Production: what's live, how to deploy each part, credentials, publishing models, rollback |
| `docs/LICENSING.md` | The design of accounts, licensing, model encryption and analytics |
| `docs/BUILD.md` | Packaging the desktop app |
| `docs/HOMEPAGE.md` | The homepage and closed beta |
| `apps/api/README.md` | The API contract the desktop and web apps code against |
