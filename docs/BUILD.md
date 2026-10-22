# Building the desktop app

`.github/workflows/build.yml` builds unsigned macOS (Apple Silicon) and Windows x64 installers, boots each one with
`--smoke`, and publishes them to the R2 release feed.
- A `v*` tag publishes to `stable`.
- A manual run ("Build desktop app" → Run workflow) publishes to nothing, `test` or `stable`, as chosen.
- Artifacts also land on the run page: `narator-mac` (`.dmg`, `.zip`) and `narator-windows` (`.exe`), plus
  blockmaps and `latest*.yml`.

The release steps and the rules (versions only go up; `MIN_APP_VERSION` follows a published build) are in
[INFRA.md "Releasing the desktop app"](INFRA.md#releasing-the-desktop-app).

## Checking a build locally

`pnpm -C apps/desktop smoke` builds the unpacked app for this OS and boots it with `--smoke`
(`main/core/smoke.ts`). It checks that the startup had no error, that the migrations applied, that the media server
answers, that sharp and onnxruntime load, that the bundled watermark font renders, that the worker files are present,
that the renderer mounted, that chapter images work end to end (strip and legacy sources, preview bands, the region
and panel routes, the text-removal fallback, scrolling the canvas; `main/core/chapterImageSmoke.ts`), and that there
were no console errors. It prints one JSON line and exits 0 or 1.
- It uses a throwaway userData, so it never touches a real `app.db`.
- CI runs the same script (`tools/scripts/smoke.mjs`) on every release build, and a Linux smoke
  (`desktop-smoke.yml`) runs on changes to dependencies, the builder config or startup code.
- **Stop `pnpm dev` first.** Dev writes its own dev-mode `app/main.js`, which the packager would pick up, and the
  build's `next build` overwrites `renderer/.next`, so a dev server left running then serves 500s until you stop it,
  `rm -rf apps/desktop/renderer/.next` and start it again.

## Why each platform builds on its own runner

`better-sqlite3`, `sharp` and `onnxruntime-node` are native. They are N-API
prebuilds, so nothing is rebuilt for Electron, but install picks each package's
binary for the OS it runs on, so a macOS `.dmg` can only be produced on a macOS
runner. Nothing here cross-compiles; that is what the matrix is for.

## Things that will bite

### Installers contain no models

Since model delivery shipped (2026-09-30), `electron-builder.yml` packages no ONNX files. A packaged app
downloads every model after sign-in from `/v1/models` (see `docs/desktop/ml-and-models.md` and
`docs/INFRA.md` "Publishing models"). CI therefore needs no model files. A build is only useful once the
models are published to production, or its model-using stages fail with "Models are still downloading" or
"not available for this app version".

The files in `apps/desktop/resources/models` still matter in two places:
- **Dev** reads them directly unless `NARATOR_MODELS=remote`.
- **The publisher** encrypts from them.

`kokoro-v1.0.onnx` and `voices-v1.0.bin` are Git LFS objects. If
`head -c 40 apps/desktop/resources/models/kokoro-v1.0.onnx` prints `version https://git-lfs...`, run
`git lfs pull`. `vision_model.onnx`, `facebubble.onnx` and `panel_detector.onnx` are gitignored, so copy them in by
hand (the last two are our own Kaggle exports: `training/{facebubble,panels}/out/` at the repo root, see docs/training).
`best.onnx` (the retired AGPL panel model, still in LFS) is only the reference model of `eval:chunk`.

### ffmpeg is expected on the user's machine

`main/shared/media/ffmpeg.ts` spawns `ffmpeg`/`ffprobe` from `PATH`. Nothing is
bundled, so on a clean Mac or Windows the **video and music stages fail** until
the user installs it (`brew install ffmpeg`, `winget install ffmpeg`).
`FFMPEG_PATH` / `FFPROBE_PATH` override the lookup without a code change.

Bundling `ffmpeg-static` would remove this, at roughly +80 MB per platform. Not
done here because "just make it run" did not obviously include a 4× size
increase — it is a one-dependency change if that trade flips.

### API keys do not ship, and should not

A fresh install has **no API keys and no models chosen**, so every model-backed
stage fails on first use with a message pointing at Settings. Both are entered in
the app: **Settings → Providers** for the Gemini / OpenRouter / Sarvam keys, and
**Settings → Models** for which provider and model each stage runs. They are
stored in `app.db` in the userData folder, with the keys encrypted by the OS
keychain (Keychain on macOS, DPAPI on Windows). Settings shows a key as NOT
encrypted where no keychain is available — in practice only Linux without a
keyring.

`.env` no longer carries keys or models at all. A packaged build still reads a
`.env` from the userData folder, next to `app.db`, but only for the tuning knobs
listed in `.env.example`.

### macOS: Gatekeeper will refuse the app

Unsigned and un-notarized, so the first launch reports the app "is damaged and
can't be opened". It is not damaged — that is the quarantine attribute. Clear it
after copying to Applications:

```bash
xattr -cr /Applications/Narator.app
```

Also note `macos-latest` is **Apple Silicon**. The `.dmg` will not run on an
Intel Mac; that needs `macos-13` in the matrix, or a universal build.

### Windows: SmartScreen warning

Unsigned, so Windows shows "Windows protected your PC" → More info → Run anyway.
Expected, not a build failure.

## What this build does not do (yet)

- **Code signing and notarization** (plan 02 R7). Until then, macOS updates by download and Windows shows
  SmartScreen once.
- **Intel Macs and Linux.** Linux builds exist for local testing and the CI smoke only.
