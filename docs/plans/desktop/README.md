# Desktop fix plans (from the 2026-09-30 audit)

The desktop fixes from [the audit](../../audit/README.md), grouped into plans that can each be handed out on
their own. Each plan follows the [delegate-stage](../../../.claude/skills/delegate-stage/SKILL.md) workflow:

- the `stage-implementer` agent builds one stage at a time;
- the orchestrator (Opus) verifies each stage before the next one starts.

The API and web fixes from the audit (O-4, O-5, O-6 server side, A-3, A-4, S-1, S-3) are not in these plans.

## Key files

| Path | Role |
|---|---|
| `docs/audit/README.md` | Ranked findings. Ids like O-2 and D-1 point into the audit reports |
| `docs/audit/{operations,security,desktop-code-quality}.md` | The evidence behind each id |
| `.claude/skills/delegate-stage/SKILL.md` | How a stage is briefed and verified |
| `.claude/agents/stage-implementer.md` | The agent's hard rules (no deploy, no commit, no paid runs, dev-app check) |

## Decisions the user made (2026-09-30)

| Question | Answer | Where it matters |
|---|---|---|
| Where installers and the update feed live | **Public R2 bucket** `narator-releases` on `narrator-dl.dineshwar.me`, electron-updater `generic` provider | [02](02-release-channel.md) |
| Code signing | **The beta ships unsigned; signing comes later.** Windows auto-updates; macOS shows "download the new version" instead | [02](02-release-channel.md) stage R7 |
| Platforms | **macOS Apple Silicon + Windows x64** (no Intel Mac, no Linux release) | [02](02-release-channel.md) |
| AGPL detector models (O-1) | **There is no Ultralytics licence, so retrain on a permissive detector** | [04](04-detector-retrain.md) |

## The plans

| # | Plan | Audit ids | Size | Blocks the first release? |
|---|---|---|---|---|
| 01 | [Cancellation reaches ffmpeg and model calls](01-cancellation.md) | D-1, D-2, D-3, part of D-5 | S-M | Yes (High) |
| 02 | [Release channel: versioning, packaged smoke test, R2 feed, auto-update, download page](02-release-channel.md) | O-2, O-7, O-8, O-15, O-17, O-26, S-7 (build.yml) | L | Yes (Critical) |
| 03 | [Electron upgrade and renderer hardening](03-electron-upgrade-and-hardening.md) | O-3, O-20, O-22, S-2, S-4 | M-L | Yes (High) |
| 04 | [Retrain the panel and face detectors off Ultralytics](04-detector-retrain.md) | O-1 | L (mostly user and GPU time) | Yes (Critical, legal) |
| 05 | [Crash and error visibility](05-error-visibility.md) | O-12, D-5, D-6 | M | No, but wanted before testers |
| 06 | [Checks for the orchestration layer](06-orchestration-checks.md) | D-4 | M | No |
| 07 | [Known bugs and maintainability](07-bugs-and-maintainability.md) | known-bug list, D-7..D-13 | S bugs, M refactors | Stage B1 before release |
| 08 | [Face recognition: per-member score scale](08-face-recognition.md) | davina abstains / Yakovlevna over-fires | S fixes 1-5, M encoder trial | No — after gallery cleanup |
| 09 | [Own the detector models: licence + retraining runbook](09-model-ownership.md) | O-1 (ownership side), NC-8 | L (labelling + counsel) | Yes, with 04 |
| 10 | [Face + bubble detector: teacher → student on Kaggle](10-facebubble-detector.md) | O-1 (face model), framing | L (implementation + ~12 GPU-h) | Yes, replaces the AGPL face model |
| 11 | [Panel detector: own model on reviewed chapters](11-panel-detector.md) | O-1 (panel model), chunk quality | L (labelling by the user + ~GPU-h) | Yes, replaces the AGPL panel model |
| 12 | [Manga panels (future, not planned)](12-manga-panels.md) | manga support | — | No |
| 13 | [Panel detector integration: combine rule, refill, gate, swap](13-panel-detector-integration.md) | O-1 (panel model), chunk quality | M | Yes, after the gate |
| 16 | [Fine-tune the cast face encoder](16-face-encoder-finetune.md) | wrong and missing cast names, split groups | L (dataset + Kaggle runs) | No |
| 17 | [Test the fine-tuned face encoder in the app](17-arcface-app-test.md) (True Beauty, arc-1.0 vs stock CLIP on the same faces) | is the plan 16 gain real on an unseen series | M (agent run, free stages only) | No |
| 19 | [Voice customization: user-controlled TTS profile in Settings and a chapter TTS pane](19-voice-customization.md) | hardcoded Kokoro voices, emotion pacing, speed; OpenRouter TTS later | L (5 stages) | No (stage 5 paid) |
| 20 | [One layer for online providers: shared transport + per-capability ports/adapters](20-remote-provider-layer.md) | hand-rolled HTTP per integration (no retry/timeout/cost on Sarvam TTS); base for OpenRouter speech and future online capabilities | M–L (4 stages) | No (stage 4 paid) |
| 20 | [Seamless model updates, and safer cast naming](20-model-updates-and-cast-naming.md) | derived data redone when a model changes; wrong CLIP names in crowded / featureless panels, one-person-per-panel | M (refresher) + M (naming rules, measured) | No |
| 21 | [Video watermark: one app-wide image or text mark, burned into every video](21-video-watermark.md) | user request; placement research + corner-overlap measurement | M (3 stages) | No |
| 22 | [Range intro: a cold-open hook cut from the range's own panels](22-range-intro.md) | user request; hook/retention research; reuses the thumbnail hook pick + clip renderer | M–L (4 stages + optional music) | No (one paid generate to verify) |
| 23 | [Agent harness over MCP: Claude Code / Codex as the app's model](23-agent-harness-mcp.md) | user request; run model calls on the user's harness subscription, no API key | L (5 stages + spike) | Built, uncommitted |
| 25 | [A language system, and subtitles timed by a speech model](25-language-and-subtitles.md) | English assumed in scattered code; one wall-of-text cue per panel; narration rows carry their language (other languages paused). Supersedes 21-subtitle-timing | L (8 stages, 0 is a measurement gate) | No |

## Order

Desktop stages run **one at a time**. They share `package.json`, the lockfile, `main.ts` and the dev app,
so parallel desktop stages collide. Work outside `apps/desktop` (Colab training, `infra/`, `apps/web`) may run
alongside.

```
Now, desktop lane (sequential):
  01 cancellation ─► 04.R1a reviewed flag ─► 02.R1 version + packaged smoke ─► 03 Electron upgrade
     ─► 02.R3..R5 size, feed, updater
     ─► 07.B1 known bugs ─► 05 error visibility ─► 06 checks ─► 07 refactors

Parallel lanes:
  04 R0..R3 research, labelling, training (user + Kaggle; now `training/`, runbooks in docs/training)
  02.R2 infra (Terraform: bucket + custom domain)   — may run next to any desktop stage
  02.R6 web /download page                          — may run next to any desktop stage

Joins:
  04.R4 desktop decoder stage goes into the desktop lane once a model has passed R3.
  First beta release = 01 + 02 + 03 + 04 + 07.B1 done.
```

Why this order:
- **01 comes first.** It is small and self-contained, and it touches `main.ts` `before-quit`, which 02
  and 03 also edit. Landing it first means later stages build on the final quit path.
- **The 02.R1 packaged smoke test comes before 03.** The Electron upgrade is exactly the change that breaks a
  packaged app while `pnpm build` stays green. The smoke test is what proves 03 worked on macOS and Windows.
- **03 comes before the updater (02.R5).** electron-updater goes in on the Electron you ship. The first
  release must not be on an end-of-life Electron (O-3). Otherwise the first update fixes the runtime under
  every tester.
- **04 is the long pole.** Start R0 (the licence research) now, because it gates the release on its own.
  R1a (the reviewed flag) goes early in the desktop lane so the user can review chapters while the rest is built.

## What the user has to do

These are blocked for agents in auto mode, or need your accounts or money. Each plan lists its exact commands
at the stage that needs them.

| When | What | Plan |
|---|---|---|
| **Now** | **Publish only CLIP (`vision_model`), `kokoro` and `voices` to production. Do NOT publish `best.onnx` or `anime-face-detector.onnx`.** Serving them from R2 through the API is a distribution under AGPL-3.0 (O-1) | 04 |
| Now | Decide on the training-data question: the panels and faces come from third-party manhwa pages. Taking it to counsel is advised (audit NC-8) | 04 R0 |
| 02.R2 | `terraform apply` for the `narator-releases` bucket and its custom domain | 02 |
| 02.R2 | Create an R2 API token with Object Read & Write on `narator-releases` only, then `gh secret set` it into a new `release` environment | 02 |
| 02.R2 | Create the GitHub `release` environment with a deployment rule allowing only `v*` tags | 02 |
| 02.R8 | Push the first `v*` tag once every blocker is done | 02 |
| 02.R6 | Set `BETA_DOWNLOAD_URL` in `apps/api/wrangler.toml` `[env.production.vars]` (a commit, then deploy) | 02 |
| 02.R7, later | Apple Developer ID ($99/yr) and Azure Trusted Signing for Windows | 02 |
| 02.R3 | Decide on ffmpeg: bundle it (~+80 MB per installer) or detect it and link an installer. The default is detect-and-link | 02 |
| 04 | Labelling time, a Colab GPU, and the final call on each candidate model | 04 |

**Detector work (10, 11) in progress: start from [HANDOFF-detectors.md](HANDOFF-detectors.md).**

## Rules that apply to every stage

The agent already has these built in; the orchestrator re-checks them.

- Record the baseline (`pnpm -C apps/desktop typecheck`, `check`, `lint`) before editing, and add zero new errors.
- A test the plan marks **fail-before** must be run against the old code first, and the report must show it
  failing.
- No paid model calls. Tests that need a model use a fake (see [06](06-orchestration-checks.md)).
- After any change to dependencies, electron-builder config, workers or `main.ts`: boot the packaged
  app. Once 02.R1 lands, that means `pnpm -C apps/desktop smoke`.
- When a stage changes behaviour documented in `docs/desktop/`, `docs/BUILD.md`, `docs/INFRA.md` or `CLAUDE.md`,
  fix the doc in the same stage ("when a doc and the code disagree, the code is right").
