# Narrator documentation

Engineering docs for the three services, plus the cross-cutting docs they share. Start with the
service you're changing; each folder has its own index.

| Service | What it is | Docs |
|---|---|---|
| Desktop app (`apps/desktop`) | The product: turns manhwa chapters into narrated recap videos locally | [desktop/](desktop/README.md) |
| API (`apps/api`) | Cloudflare Worker: accounts, devices, closed beta, telemetry, model delivery | [api/](api/README.md) |
| Web app (`apps/web`) | Vercel: homepage, sign-in, account, beta application and admin | [web/](web/README.md) |

## Cross-cutting

| Doc | Covers |
|---|---|
| [INFRA.md](INFRA.md) | Production: what's live, deploying each service, credentials, publishing models, rollback |
| [LICENSING.md](LICENSING.md) | Design of accounts, licensing, model encryption and analytics, with what was built |
| [BUILD.md](BUILD.md) | Building desktop installers in CI |
| [training/](training/README.md) | Training our own detector models (panels, facebubble) on Kaggle: setup, runbooks, the app contract |
| [MODEL-SELECTION.md](MODEL-SELECTION.md) | Measured vision and narration model comparison: cost, quality, provider quirks, and the ranking for routing |
| [HOMEPAGE.md](HOMEPAGE.md) | Homepage and closed-beta design history |
| [audit/](audit/README.md) | Production-readiness audit (2026-09-30): verdicts, ship blockers, fix order |
| [plans/desktop/](plans/desktop/README.md) | Staged fix plans for the desktop audit findings (release channel, Electron upgrade, detector retrain, …) |
| [jev.md](jev.md) | Notes on the Jev System One model |
| [`apps/api/README.md`](../apps/api/README.md) | The API contract the desktop and web apps code against |
| [`CLAUDE.md`](../CLAUDE.md) | Code layout and change rules (also what AI agents read) |

## Conventions in these docs

- File paths are repo-root-relative and verified against the code when written. There are no line numbers,
  because they drift.
- Every doc opens with what it covers and a **Key files** table.
- When a doc and the code disagree, the code is right. Fix the doc in the same change.
