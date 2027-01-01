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

Built plans are removed from this folder once done (2026-11-07: 01, 03, 05, 06, 17, 18, 21 ×2, 22, 23, 24, 25, 27, 30, 31,
chapter-image-regions). Their text is in git history; how the built systems work is in `docs/desktop/`. Plan 27
was never committed and is lost; plan 30 restates its rules.

| # | Plan | Audit ids | Size | Blocks the first release? |
|---|---|---|---|---|
| 02 | [Release channel: versioning, packaged smoke test, R2 feed, auto-update, download page](02-release-channel.md) | O-2, O-7, O-8, O-15, O-17, O-26, S-7 (build.yml) | L | Yes (Critical) |
| 04 | [Retrain the panel and face detectors off Ultralytics](04-detector-retrain.md) | O-1 | L (mostly user and GPU time) | Yes (Critical, legal) |
| 07 | [Known bugs and maintainability](07-bugs-and-maintainability.md) | known-bug list, D-7..D-13 | S bugs, M refactors | Stage B1 before release |
| 08 | [Face recognition: per-member score scale](08-face-recognition.md) | davina abstains / Yakovlevna over-fires | S fixes 1-5, M encoder trial | No — after gallery cleanup |
| 09 | [Own the detector models: licence + retraining runbook](09-model-ownership.md) | O-1 (ownership side), NC-8 | L (labelling + counsel) | Yes, with 04 |
| 10 | [Face + bubble detector: teacher → student on Kaggle](10-facebubble-detector.md) | O-1 (face model), framing | L (implementation + ~12 GPU-h) | Yes, replaces the AGPL face model |
| 11 | [Panel detector: own model on reviewed chapters](11-panel-detector.md) | O-1 (panel model), chunk quality | L (labelling by the user + ~GPU-h) | Yes, replaces the AGPL panel model |
| 12 | [Manga panels (future, not planned)](12-manga-panels.md) | manga support | — | No |
| 13 | [Panel detector integration: combine rule, refill, gate, swap](13-panel-detector-integration.md) | O-1 (panel model), chunk quality | M | Yes, after the gate |
| 16 | [Fine-tune the cast face encoder](16-face-encoder-finetune.md) | wrong and missing cast names, split groups | L (dataset + Kaggle runs) | No |
| 19 | [Voice customization: user-controlled TTS profile in Settings and a chapter TTS pane](19-voice-customization.md) | hardcoded Kokoro voices, emotion pacing, speed; OpenRouter TTS later | L (5 stages) | No (stage 5 paid) |
| 20 | [One layer for online providers: shared transport + per-capability ports/adapters](20-remote-provider-layer.md) | hand-rolled HTTP per integration (no retry/timeout/cost on Sarvam TTS); base for OpenRouter speech and future online capabilities | M–L (4 stages) | No (stage 4 paid) |
| 20 | [Seamless model updates, and safer cast naming](20-model-updates-and-cast-naming.md) | derived data redone when a model changes; wrong CLIP names in crowded / featureless panels, one-person-per-panel | M (refresher) + M (naming rules, measured) | No |
| 26 | [Speaker labelling by a harness](26-agent-speakers.md) | Hand-labelling speakers is slow; a harness proposes labels over MCP, measured against hand labels and the nearest-face guess before anything is stored | M (stage 1 = read tool + measurement, built) | Partly |
| 28 | [Live updates: the window follows what an agent changes](28-live-updates.md) | MCP edits go through `createCaller` and announce nothing, so open pages go stale; an open chapter page never attaches to an agent-started run | S–M (4 stages) | No |
| 32 | [Shorts mode: 9:16 recap reels made by the app, written by any model in a few thousand tokens](32-shorts.md) | user request; Short 01 prototype (`docs/shorts/`); a model writes a ≤2k-token script, the app voices, aligns, cuts on beats, captions and mixes | L (10 stages) | No |
| 33 | [Prompt quality round: app contract under the narrator's voice, vision problem list](33-prompt-quality-round.md) | narration prompt audit 2026-11-12; vision problems from 5 sessions; custom narrator style (future) | L (12 stages, A/B on the bake-off harness, no paid calls) | No |
| 34 | [Publish to YouTube from the app (desktop-direct)](34-youtube-publishing.md) | user request: upload, thumbnail, subtitles, playlists; OAuth PKCE + loopback straight to Google, no server in the path | L (Y0 yours + 8 stages; quota calls only, no billing) | No |
| 35 | [ElevenLabs voice, and engines that own their settings](35-elevenlabs-tts.md) | user request: ElevenLabs TTS + a cleaner engine abstraction; per-engine spec (settings) + engine (synthesis) + editor section | M (5 stages; one billed line to verify live) | Built, uncommitted; live API untried |
| 36 | [Animated panels (GIFs in a chapter)](36-animated-panels.md) | ch100 pull failed on a GIF; keep the animation, show vision the motion, loop it in the video | M (5 stages) | Built, uncommitted; clip render untried on a real chapter |
| 37 | [Autonomy: "make the video of this series" with no human stop](37-autonomy.md) | ch77–83 MCP runs: logout under load (root-caused), agent-owned chapter order, filler chapters, castId review stop, memory drift, missing MCP tools, chunk/frame checks by request kinds | L (23 stages; L1–L3 first) | Planned |
| 38 | [Connectors: one mechanism for social platforms (BYOK, local, agent-callable)](38-connectors.md) · [YouTube API notes](38-youtube-reference.md) | user request; generalises 34 into spec + adapter + service, capabilities callable from UI and agent, wizard driven by the spec | L (4 stages; fake connector first, then YouTube) | No |
| 39 | [Dialogue mode: a chapter told as a conversation between hosts](39-dialogue-mode.md) | user request: multi-voice recap instead of one narrator; write turns, tag to panels, voice with ElevenLabs Text to Dialogue, slice per panel; branch `dialogue-mode` (originally planned as 36) | M–L (8 stages D0–D7; D0, D6 paid, ~0.02 and ~0.45 USD) | Planned |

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
