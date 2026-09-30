# Building the desktop app

`.github/workflows/build.yml` produces unsigned macOS and Windows builds.
Run it from the Actions tab ("Build desktop app" → Run workflow), or push a `v*`
tag. Artifacts land on the run page: `narator-mac` (`.dmg`) and
`narator-windows` (`.exe`).

There is no signing, no auto-update, and no Releases integration. That is
deliberate — see "What this build does not do".

## Why each platform builds on its own runner

`better-sqlite3`, `sharp` and `onnxruntime-node` are native. `postinstall` runs
`electron-rebuild` against Electron's ABI on whatever machine it runs on, so a
macOS `.dmg` can only be produced on a macOS runner. Nothing here
cross-compiles; that is what the matrix is for.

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

`best.onnx`, `kokoro-v1.0.onnx` and `voices-v1.0.bin` are Git LFS objects. If
`head -c 40 apps/desktop/resources/models/best.onnx` prints `version https://git-lfs...`, run
`git lfs pull`. `vision_model.onnx` and `anime-face-detector.onnx` are gitignored, so copy them in by hand.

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

## What this build does not do

Auto-update, code signing, notarization, Releases, Linux targets, and a
universal macOS binary. Each is a real piece of work with its own credentials;
none is needed to get a runnable app onto a machine.
