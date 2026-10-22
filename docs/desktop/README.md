# Narrator desktop docs

Index of the engineering documentation for `apps/desktop`, the Narrator desktop app (Nextron: Next.js renderer + Electron main process).

## What the app is

Narrator turns webtoon/manga chapters into narrated recap videos. A chapter goes through a pipeline: panel detection (our YOLOX model, plus a frame model for each panel's video frame), cast identification (face and bubble detection + CLIP), vision (an LLM reads each panel; OCR reads text-only ones), narration (an LLM writes the script, with name tags for people not yet named), TTS (the series' voice profile: Kokoro, OpenRouter speech or Sarvam), optional text removal (OCR + LaMa), and video render (ffmpeg, with an optional watermark), plus thumbnails, range intros and background music. Everything runs on the user's machine except the model calls (Gemini, OpenRouter, Sarvam, with the user's own keys, plain-HTTP ones through one transport in `main/shared/remote`) and the account/model-delivery service in `apps/api`.

## One-paragraph tour

The **renderer** is a Next.js 14 static export (Pages Router) that talks to the **main process** only through one typed tRPC router carried over Electron IPC ([IPC](ipc.md)). Main is where all logic lives: a feature-first tree (`main/features/*`) of pipeline stages and domains, an orchestrator (`main/pipeline`), shared infrastructure (`main/shared`: SQLite via Drizzle, on-disk asset storage, the LLM client, settings), and local ONNX inference on piscina worker threads (`main/ml`). Bytes never cross IPC: images, audio and video are served to `<img>`/`<audio>`/`<video>` from a token-guarded `127.0.0.1` HTTP server. Sign-in (`main/features/account`) gates paid work and unlocks encrypted model downloads (`main/features/models`). Start with [Architecture](architecture.md).

## Index

| Doc | Covers |
|---|---|
| [Architecture](architecture.md) | Process model, startup sequence, `main/` layout, dependency rules |
| [IPC](ipc.md) | tRPC over electron-trpc, the lazy client, the localhost media server |
| [Data and storage](data-and-storage.md) | SQLite/Drizzle schema, repositories, migrations, asset storage, chapter image strips, the derived cache and the orphan sweep |
| [ML and models](ml-and-models.md) | ONNX sessions, worker pool, model delivery and encryption |
| [LLM and settings](llm-and-settings.md) | Slots, API keys, `LLMService`, the online-vendor transport, usage ledger, call trace |
| [Account and telemetry](account-and-telemetry.md) | PKCE login, session state machine, gates, telemetry allowlist |
| [Configuration](configuration.md) | Every env var and knob, dev vs packaged |
| [Build and packaging](build-and-packaging.md) | nextron build, electron-builder, fuses, verifying a packaged app |
| [Testing](testing.md) | `apps/desktop/tools/checks`, typecheck/lint, CDP-based UI verification |
| [Pipeline](pipeline.md) | Orchestrator: `STAGE_ORDER`, runs, jobs, resume, cancellation |
| [Chunking stage](stages/chunking.md) | Panel detection and the frame model |
| [Vision stage](stages/vision.md) | Per-panel LLM reading |
| [Cast stage](stages/cast.md) | Face and bubble detection, embeddings, naming, cast registry, castResolve |
| [Narration stage](stages/narration.md) | Script writing, name tags, pacing, story memory |
| [TTS stage](stages/tts.md) | Voice profiles, speech engines (Kokoro, OpenRouter, Sarvam) |
| [Cleaning stage](stages/cleaning.md) | Optional text removal from the video frames (OCR mask + LaMa) |
| [Music stage](stages/music.md) | Emotion-tagged background beds |
| [Video stage](stages/video.md) | Clip planning, Ken Burns, ffmpeg render, audio mix, watermark, range intros |
| [Thumbnail stage](stages/thumbnail.md) | Thumbnail generator graph with its review and repaint loop |
| [Library and sources](library-and-sources.md) | Series/chapter/panel routers, scrapers |
| [Renderer](renderer.md) | Next.js UI, design language, pages |

Repo-level docs: [INFRA](../INFRA.md) (api/web/infra runbook), [LICENSING](../LICENSING.md) (accounts, model encryption plan), [BUILD](../BUILD.md) (CI builds).

The project map for agents is `CLAUDE.md` at the repo root; where it and the code disagree, the code (and these docs) win.
