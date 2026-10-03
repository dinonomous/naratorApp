# Plan 15: Ownership, licensing and legal readiness (models + SaaS)

## Context

The user wants the models (panel detector, facebubble) to be **legally theirs**: no copying and no use outside the
apps they allow. Narrator must also be ready to sell as a production SaaS (desktop app + `apps/api` + `apps/web`).

Plan 09 §2 (`docs/plans/desktop/09-model-ownership.md`) already sets out the theory.
- No certificate makes a model "yours".
- Ownership comes in layers: clean provenance, a named owner, a proprietary licence that the user agrees to by
  contract, trade-secret measures (encryption, which already exists), and marks or a watermark that prove theft.

Research for this plan (2026-10-04) found these problems, worst first:

1. **AGPL model in production.** `panel-detector@2026.10.1` on the model server is `best.onnx` (Ultralytics YOLO11m,
   AGPL). The app code now runs the YOLOX `panel_detector.onnx` (plan 14, uncommitted, user-tested OK).
   Released 1.0.0 builds still decode the old 512² format.
2. **GPL code inside the app.** `phonemizer` (npm, labelled Apache-2.0) bundles **eSpeak NG (GPL-3.0)** as wasm,
   with no notice. Kokoro TTS calls it (`main/ml/workers/kokoro.worker.ts:5`, en-us only).
3. **Scrapers.** Every chapter enters through them (Webtoons, MangaDex, Asura: an unlicensed scan site, plus a
   Puppeteer fallback). There is no import UI, although `chapters.register` already takes `rawImagePath`.
4. **No legal documents.** There are no Terms, EULA, model licence, Acceptable Use Policy, refund policy or
   copyright-complaint contact. Acceptance is recorded nowhere. The privacy page has gaps (audit O-14).
5. **No marks.**
   - No third-party notices file, and no `license` field in any package.json.
   - The panel ONNX carries no owner metadata. facebubble's `stamp()` does write it.
   - Two different owner names are in the configs.
6. **No proof the manifest is genuine.** It is trusted on TLS + bearer token alone, and the sha256 and the key come
   in the same response.
7. **Unsigned installers.** `identity: null`; Windows has no signing.

**User decisions (2026-10-04):**
- Owner = **Dineshwar Nagubothu**, personally (an IP assignment follows if a company is formed).
- Shipped product = **file import only**: no scrapers in the packaged app.
- **Replace eSpeak** with a G2P that has no GPL in it.
- **Claude drafts** every legal document and **a lawyer reviews** them before launch.

Constant used everywhere below: `OWNER = "Dineshwar Nagubothu"`, `LEGAL_VERSION = "2026-10-<day>"` (bumped on
any change to a legal document).

Work is staged (`delegate-stage`: Sonnet builds, Opus verifies each stage). Commits use the dirty-tree technique;
`pnpm dev` stays stopped while main/ is edited. Production steps that auto mode blocks (`--remote` publish,
`wrangler d1 migrations apply --remote`, `gh secret set`) are handed to the user as exact commands.

---

## Stage A: get the AGPL model out of production (first, blocks the beta)

1. **Commit plan 14's switch** (already tested by the user): `main/core/config.ts` (`yoloInputSize`),
   `main/ml/workers/yolo.worker.ts` (uses `runPanelWindow` from `main/ml/panelDetect.ts`), `chunk.ts`,
   `workerPool.ts` (`panel_detector.onnx`). Leave the `.env` `NARATOR_MODELS` line local; it's gitignored.
2. **Stamp the v9 ONNX** without retraining:
   - move facebubble's `stamp()` (`training/facebubble/src/export.py:8`) to a shared
     `training/common/stamp.py` taking `owner, version, extra` (facebubble keeps its `teachers` and `data`
     keys through `extra`);
   - the panels kit calls it after `export_onnx` (`training/panels/src/pipeline.py:25`), with the
     `staging/kit` copy regenerated;
   - for now, stamp `out/20261004-0234/out/panel_detector.onnx` by hand with
     `framework=YOLOX-S d872c71 (Apache-2.0)`, `starting_weights=yolox_s.pth COCO`, `data=own labels, plan 14`.
   - set `owner: Dineshwar Nagubothu` in `training/panels/config.yaml (done 2026-10-04)`.
3. **Model card** `training/model-cards/panel-detector-2026.10.2/card.md` (plan 09 §2.1 list):
   - dataset manifest (each image's sha256, source chapter) and the COCO json hashes;
   - YOLOX commit and `yolox_s.pth` sha256;
   - `train_log.txt` metrics and the final ONNX sha256.
   - No images.
4. **Version and publish:**
   - bump `apps/desktop/package.json` to **1.0.1**;
   - publish `panel-detector 2026.10.2 resources/models/panel_detector.onnx --min-app 1.0.1` (`--local` first,
     then the user runs `--remote`);
   - once 1.0.1 is out: raise `MIN_APP_VERSION` (`apps/api/wrangler.toml`) to 1.0.1, then
     `--deactivate panel-detector@2026.10.1 --remote`. 1.0.0 builds then get "update required" instead of the
     AGPL model.
   - First, read-only: `wrangler d1 execute narator --remote --env production "select name,version,file,active from model_versions"`
     to confirm what is actually live.
5. **Delete `best.onnx`** from `resources/models` and Git LFS. Its decode code was already removed
   (`decodeYoloOutput`/`letterboxTensor` stay only if the evals still use them).
6. **Docs:**
   - `docs/INFRA.md` publish commands (`best.onnx` → `panel_detector.onnx`);
   - `docs/LICENSING.md` §5.1 table: add an **upstream licence** column for every model (YOLOX Apache-2.0,
     RF-DETR Apache-2.0, Kokoro Apache-2.0, CLIP ViT-B/32 MIT; confirm the source repo of `vision_model.onnx`);
   - `docs/desktop/ml-and-models.md`, CLAUDE.md `ml/` lines.

**Verify:**
- the `--local` publish, then a dev app with `NARATOR_MODELS=remote` downloads 2026.10.2 and chunks one chapter;
- `models.check`, `modelDownload.check`, `apps/api` vitest green;
- `onnx.load(...).metadata_props` shows the owner.

## Stage B: replace eSpeak NG with a G2P that has no GPL in it

- **New** `main/ml/g2p/` (import-free, so checks can run it), English (en-us) only, which matches today's use:
  1. **Lexicon:** misaki's `us_gold.json` + `us_silver.json` (hexgrad/misaki, Apache-2.0; the same IPA set
     Kokoro was trained on, so `kokoroVocab.json` maps it directly). Vendored as one JSON in `main/ml/g2p/`, with
     its licence in the notices. Confirm the data licence before vendoring.
  2. **Out-of-vocabulary words** (names like "Yakovlevna"):
     - NRL letter-to-sound rules (1976 US Navy report, public domain), ported to TS, output mapped to Kokoro IPA;
     - numbers and abbreviations are already expanded upstream (`features/tts/ttsText.ts`);
     - all-caps acronyms are spelled letter by letter.
  3. **Stress and punctuation:** keep `phonemizeKeepingPunctuation`'s contract (`kokoro.worker.ts:82-97`). Only
     the `rawPhonemize` call is swapped.
- Remove the `phonemizer` dependency (`apps/desktop/package.json:62`, `main/ml/ttsPunct.check.mjs`). Stop
  `pnpm dev` before touching package.json.
- **Eval** `tools/evals/g2p-eval.ts`: phonemize every `narration_results` text from a DB copy with both old
  (eSpeak, dev-only, run before removal) and new. Report:
  - the per-word mismatch rate;
  - the 50 most frequent mismatches.
- **Listening A/B:** render one chapter's TTS with each and have the user listen. Gate: no word the user marks
  as wrong on a frequent word. OOV names may differ.
- **Check** `tools/checks/g2p.check.ts`: lexicon hits, OOV fallback non-empty, punctuation kept, output ⊂ vocab.

## Stage C: scrapers out of the shipped app, file import in

- **Build flag:** `__SCRAPERS__` via webpack `DefinePlugin` in `nextron.config.js` (main) and
  `renderer/next.config.js`: `true` in dev, `false` in production builds. Code behind `if (__SCRAPERS__)` is
  removed by the minifier, so the packaged app.asar contains no adapter. Dev keeps them for the user's own work.
  - Main: `main/trpc/router.ts:39` mounts `scrapers` only when the flag is set; `chapters.scrapeAndRegister`
    (`library/routers/chapters.ts:65`) is gated the same way.
  - Renderer: Browse entry (`components/layout/Sidebar.tsx:21`), `pages/browse/*`, and the URL field in
    `AddChapterCard.tsx`, `ChaptersSection.tsx:75` and `pages/library/chapter.tsx:112` are hidden.
- **Import UI** (new, in `AddChapterCard`): "Import chapter":
  - pick one tall image, several page images, a folder, or a `.cbz`/`.zip` (unzip in main; check for an
    already-installed zip dependency first);
  - main sorts the pages naturally, then `stitchPanels` (`features/sources/shared/stitch.ts:57`, which moves to
    `shared/media/stitch.ts` since import now owns it), then `chapters.register({ rawImagePath })` (already
    exists, `chapters.ts:44`);
  - chapter number from the filename with an editable field.
- **Verify:**
  - `pnpm -C apps/desktop smoke` passes;
  - `grep -c "asurascans\|mangadex\|webtoons.com" dist/linux-unpacked/resources/app.asar` = 0;
  - import a folder of pages in dev and run chunk on it.

## Stage D: ownership marks, notices, packaging

- **Owner name:** `Copyright © 2026 Dineshwar Nagubothu` in `electron-builder.yml:3`. Add
  `"license": "UNLICENSED"` (npm's marker for proprietary) to `apps/desktop`, `apps/api`, `apps/web` and the root
  package.json.
- **`MODEL-LICENSE.txt`:** plan 09 §2.3's text, owner filled in. Shipped via `extraResources` beside the app and
  written into each ONNX's `license` prop.
- **Third-party notices,** generated at build by `tools/scripts/notices.mjs`:
  - `pnpm licenses list --prod --json` (built into pnpm, no new dependency) for the desktop's production
    dependencies, plus a hand-kept `tools/notices/models.md` (YOLOX, RF-DETR, Kokoro, CLIP, misaki lexicon,
    libvips LGPL-3.0 note via sharp);
  - writes `THIRD_PARTY_NOTICES.txt` into `extraResources`;
  - **fails the build** on any licence outside an allowlist (MIT, ISC, BSD-*, Apache-2.0, 0BSD, BlueOak, CC0,
    LGPL for libvips only);
  - plus a hard denylist of known GPL bundles (`phonemizer`), so a mislabelled package can't return.
  - Hooked into `smoke` and the build workflow.
  - Electron's own `LICENSES.chromium.html` already ships.
- **Settings → About:** version, "© Dineshwar Nagubothu", links to the Terms, EULA and model licence, and
  "Open-source licences", which opens the notices file.
- **Smoke checks** (`tools/scripts/smoke.mjs`):
  - the packaged binary started with `--inspect=0` must not open a debugger port, which proves the fuses
    (LICENSING §8.2 asks for this);
  - `THIRD_PARTY_NOTICES.txt` and `MODEL-LICENSE.txt` exist in resources.

## Stage E: a signed model manifest (proof the models come from you)

- **Key:**
  - the user generates an Ed25519 pair once (`node -e` with `crypto.generateKeyPairSync('ed25519')`);
  - the private key goes into the root `.env` as `MODEL_SIGNING_KEY` and a password manager, never the repo;
  - the public key is a constant in `main/core/config.ts`.
- **API:**
  - D1 migration 0004 adds `model_versions.signature`;
  - `apps/api/scripts/publish-model.ts` signs the canonical string
    `name|version|file|sha256|size|encrypted|url-or-empty` and stores it;
  - a new `--sign name@ver` subcommand backfills existing rows (kokoro `--url` rows included);
  - `services/models.ts:51-60` returns `signature`;
  - vitest cases in `apps/api/tests/models.test.ts`.
- **Desktop:**
  - pure `main/features/models/signature.ts` (`verifyManifestEntry`, `node:crypto` verify);
  - called in `store.ts` `doSync` between the parse (l.289) and `mergeManifest` (l.300);
  - an entry that fails is dropped and logged, and its sha256 and key never reach the download or the key map;
  - packaged builds require a signature, and dev accepts an unsigned entry with a warning;
  - `tools/checks/modelSignature.check.ts`: valid passes, any changed field fails, wrong key fails.
- Rows signed before the app that checks them is released → publish signed rows with `--min-app` = that app version.

## Stage F: legal documents (Claude drafts, lawyer reviews)

Drafts live in `apps/web/content/legal/*.md` with front-matter `version`, all from the same `LEGAL_VERSION`.
Pages are rendered by one shared `components/legal/LegalPage.tsx` (the privacy page's existing typography).

| Document | Route | Content |
|---|---|---|
| Terms of Service | `/terms` | Account, beta confidentiality, the model licence by reference, acceptable use by reference, user content and responsibility for rights in imported comics, paid plans (placeholder until payments), termination, liability cap, governing law India and courts of the user's city (lawyer fills in) |
| EULA (desktop) | `/eula` | Licence to the app, no reverse engineering (with the carve-outs Indian law allows), updates, auto-download of models, no extraction |
| Model licence | `/model-licence` + `MODEL-LICENSE.txt` | Plan 09 §2.3 text |
| Acceptable Use | `/acceptable-use` | Only content you have the rights to; no piracy sources; no resale of outputs as model training data; no circumvention |
| Privacy (update) | `/privacy` | Audit O-14 gaps: controller = Dineshwar Nagubothu, contact, processors (Cloudflare, Vercel, the LLM providers the user's key calls, Google OAuth), retention, DPDP Act 2023 rights + grievance officer, GDPR basis for EU users, fix the "GPU provider" claim |
| Refunds | `/refunds` | Template, published when payments launch |
| Copyright complaints | `/copyright` | A notice-and-takedown contact (IT Rules / DMCA-style) |

- **Footer links:** `components/home/Footer.tsx:14-21` and `components/auth/AuthShell.tsx:55-61`.
- **Lawyer brief** `docs/legal/BRIEF.md`:
  - every document, plus the open questions: copyrightability of weights, training on third-party manhwa
    (Manga109-s as a cleaner source), facebubble's AGPL teacher labels, recap videos and fair dealing, the
    reverse-engineering carve-outs, retention of acceptance records after account deletion;
  - so one review session covers everything.

## Stage G: record acceptance, and enforce it where models are issued

- **D1 migration** (same batch as E's 0004, or 0005): table `terms_acceptances`
  (`id, user_id FK cascade, version, accepted_at, ip, user_agent, surface 'web'|'desktop'`).
  - Cascade on account deletion is the default. The lawyer may ask for retention; note it in `BRIEF.md`.
- **API:**
  - `GET /v1/me` (`apps/api/src/routes/me.ts:8`) adds `terms: { current, accepted }`;
  - new `POST /v1/me/terms {version}` (must equal `current`) writes a row and an `audit_log` entry;
  - `GET /v1/models` and `POST /v1/devices` return 403 `{error:"terms_required"}` when the latest acceptance is
    older than `current`. **Model keys are only issued to accounts that accepted the model licence:** that's the
    binding moment;
  - `TERMS_VERSION` lives in `wrangler.toml` vars;
  - document it in `apps/api/README.md` "Facts the other apps depend on";
  - vitest: accepted, outdated, wrong version.
- **Web:**
  - beta form `components/beta/BetaForm.tsx` step 11: a required checkbox "I agree to the Terms, EULA and model
    licence" with links, then `POST /v1/me/terms` before `submit()` (`answerSchema` is not changed);
  - sign-in page: one line "By continuing you agree to …";
  - Playwright: `e2e/beta.spec.ts:17` updated, plus a new `legal.spec.ts` (every legal route renders, footer links).
- **Desktop:**
  - `main/features/account/session.ts` adds an `AccountState` `terms_required` (from `/v1/me` or the 403);
  - `renderer/components/account/AccountGate.tsx` adds a screen with the summary, links that open in the browser,
    and Accept, which calls a new `account.acceptTerms` tRPC, which calls `POST /v1/me/terms`;
  - a new `LEGAL_VERSION` makes every user accept again on next launch;
  - `tools/checks/` covers the session state mapping.

## Stage H: code signing (user buys, Claude wires)

- **macOS:**
  - Apple Developer Program, $99/yr, individual enrolment in Dineshwar Nagubothu's name;
  - `mac.identity`, `notarize: true`, then secrets `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`,
    `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`;
  - flip `UPDATES_MAC_AUTO` (`core/config.ts`).
- **Windows:**
  - an OV code-signing certificate that works from CI (cloud/HSM signing, e.g. SSL.com eSigner or Certum), or
    Azure Trusted Signing if an individual in India is eligible (check at purchase);
  - wire it through `win.signtoolOptions` / `azureSignOptions`.
- **Workflow:** `.github/workflows/build.yml:93-96` drops `CSC_IDENTITY_AUTO_DISCOVERY: false`. The user runs
  the `gh secret set` commands.
- **Verify:** `codesign --verify --deep`, `spctl -a` on the dmg; `Get-AuthenticodeSignature` on the exe; smoke on
  both runners.

## Stage I: watermark + model card at the next retrain (no retrain just for this)

- Recipe (plan 09 §2.5): about 20 secret synthetic trigger images (random textures with a fixed glyph) labelled
  with impossible boxes. They go into train only, and the set is kept outside the repo, with hashes in the card.
- **Gate:** test-set accuracy unchanged (±0.5 pt), and triggers detected ≥ 18/20.
- `training/common/verify_watermark.py <onnx>` prints the trigger hit rate: the evidence tool.
- Applies to the next panels run and the next facebubble run. The facebubble rerun can also replace its AGPL
  face-teacher labels with hand-checked ones, if the lawyer says so.

## Stage J: business and registrations (user + professionals; Claude prepares checklists only)

| Item | Who | Notes |
|---|---|---|
| Lawyer review of Stage F + `BRIEF.md` | user + Indian IP/tech lawyer | Before launch |
| Trademark search + filing, classes 9 and 42 | user (or an agent) | "Narrator" is a common word: search first, consider a distinctive logo mark. About ₹4,500/class for an individual or startup e-filing |
| Copyright registration of the software (optional) | user | Evidence, not protection. AI-assisted code needs human authorship: keep the plans, commits and design docs |
| Entity (sole prop → Pvt Ltd/LLP) + IP assignment | user + CA | Do it before taking money from investors or large customers |
| Payments: merchant of record (Paddle / Lemon Squeezy) vs Stripe/Razorpay + GST registration + LUT | user + CA | LICENSING.md open decision #4 |
| DPDP grievance officer contact | user | Named in the privacy page |

---

## Order

A (now) → B and C (parallel: separate files) → D → E + G (one D1 migration batch) → F drafts (start any time:
no code) → lawyer review → publish the legal pages and turn on enforcement → H when the certificates arrive → I at
the next retrain.
Release 1.0.1 = A + B + C + D. Release 1.0.2 = E + G (with F live).

## Verification (end to end)

1. `pnpm typecheck`, `pnpm lint`, `pnpm check`, `pnpm -C apps/api typecheck && test`,
   `pnpm -C apps/web typecheck && lint && test:e2e`, `terraform validate` (no infra change expected).
2. `pnpm -C apps/desktop smoke`:
   - boots;
   - notices and model licence present;
   - the `--inspect` probe is refused;
   - app.asar has no scraper strings;
   - `pnpm licenses` allowlist passes.
3. Local stack (`--local` D1/R2):
   - publish a signed `panel-detector 2026.10.2`;
   - a dev app (`NARATOR_MODELS=remote`, `NARATOR_AUTH=on`) signs in, gets `terms_required`, accepts, downloads,
     verifies the signature, and chunks an imported chapter;
   - tamper one manifest field in D1 and the app refuses that model.
4. A TTS A/B chapter that the user listens to (Stage B).
5. Production steps handed to the user as exact commands: the remote publish, `d1 migrations apply --remote`,
   `MIN_APP_VERSION` bump, deactivating `2026.10.1`, `gh secret set` for signing.

## Files to write at implementation start

This plan goes into the repo as `docs/plans/desktop/15-ownership-and-legal.md`, linked from plan 09's status line and
`docs/plans/desktop/HANDOFF-detectors.md`.
