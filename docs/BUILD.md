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

### Git LFS is load-bearing

The ONNX models in `resources/models` are LFS objects. `actions/checkout` must
have `lfs: true` or the build packages **133-byte pointer files** as the models.
Nothing fails at build time — the app installs, launches, and then dies on the
first inference with a model-parse error.

Worth knowing this happens locally too: a clone without LFS smudge leaves the
same pointers on disk. Check with `head -c 40 resources/models/best.onnx` — if
it says `version https://git-lfs...`, run `git lfs pull`.

### Two models are not in the repo at all

`.gitignore` excludes `vision_model.onnx` (352 MB, CLIP) and
`anime-face-detector.onnx` (390 MB). CI cannot obtain them, so a CI build ships
without them and the **castId stage will fail** — face detection and character
identification specifically. Every other stage is unaffected.

If you need castId in a distributed build, the models have to go somewhere the
workflow can fetch them (LFS like the others, a release asset, or object
storage) and a download step added before `pnpm build`.

### ffmpeg is expected on the user's machine

`main/shared/media/ffmpeg.ts` spawns `ffmpeg`/`ffprobe` from `PATH`. Nothing is
bundled, so on a clean Mac or Windows the **video and music stages fail** until
the user installs it (`brew install ffmpeg`, `winget install ffmpeg`).
`FFMPEG_PATH` / `FFPROBE_PATH` override the lookup without a code change.

Bundling `ffmpeg-static` would remove this, at roughly +80 MB per platform. Not
done here because "just make it run" did not obviously include a 4× size
increase — it is a one-dependency change if that trade flips.

### API keys do not ship, and should not

`core/config.ts` reads `.env` from `app.getAppPath()`, which in a packaged build
is inside `app.asar` — read-only, and not something to bake secrets into
anyway. So a fresh install has **no API keys** and every model-backed stage
fails on first use.

Supply `SARVAM_API_KEY` / `OPENROUTER_API_KEY` / `GOOGLE_API_KEY` by putting a
`.env` in the app's userData folder, next to `app.db` — Settings → Locations
shows the path, and "Open user data" opens it. A packaged build reads it at startup.
Real environment variables still win over it, because `dotenv` never overwrites
an existing `process.env` value. A settings screen that writes the file for you
is not in this build.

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
