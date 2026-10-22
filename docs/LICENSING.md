# Accounts, licensing and model delivery

**Status**
- Written 2026-09-27.
- **Built on 2026-09-29:** auth and licensing, and analytics (§6.3, §6.4, §7.1, §9), as `apps/api`, `apps/web`,
  `apps/desktop/main/features/account` and `infra/`.
  - Deploy steps: `docs/INFRA.md`.
  - The API contract: `apps/api/README.md`.
- **Built on 2026-09-30:** model protection and delivery (§5, §6.2 `/v1/models`, §7.2 to §7.5) and packaging
  hardening (§8). Publishing steps: `docs/INFRA.md` "Publishing models". Differences from the design below:
  - **No `packages/model-format`.** A workspace dependency becomes a nextron webpack external, so the packaged app
    would `require` raw `.ts`. The format is one import-free file, `apps/desktop/main/ml/modelFormat.ts`, which the
    publisher imports by relative path. The Worker only unwraps keys, with its own ten lines of WebCrypto.
  - **No public URLs** (D5 changed). Model files sit in a private R2 bucket and the Worker streams them, behind
    sign-in plus a registered device. Every download is audited.
  - **Kokoro comes from its GitHub release** (`thewh1teagle/kokoro-onnx` `model-files-v1.0`), verified against our
    sha256. `preprocessor_config.json` isn't delivered: `clip.worker.ts` hardcodes its values.
  - **Versions follow the app:** for each model, the newest version whose `min_app_version` the app meets
    (`X-App-Version`). `MIN_APP_VERSION` is the floor below which an app must update.
  - **Model updates can't be silent.** The server only hands out the newest version's key, so the old file stops
    decrypting. A model is therefore unavailable until its new version finishes downloading. Only the stages using it
    wait, not the whole pipeline.
- **Still design only:** billing (§6.5 plans), app updates and signing (§10).

This covers four pieces of work that share one backend:

1. **Auth and licensing:** an account and an active plan are required to use the app.
2. **Model protection:** the models we train or fine-tune never sit on disk in a readable form.
3. **Model delivery:** the installer ships without models, and the app downloads them after login.
4. **Analytics:** usage events flow to our backend.

Paths under `main/`, `renderer/` and `tools/` are relative to `apps/desktop/`, as in CLAUDE.md.

---

## 1. Goals and non-goals

**Goals**

- Nobody uses the app without an account on an active plan, **including** people using their own LLM API keys.
- Our models (the panel chunker today; the face detector and CLIP once fine-tuned) can't be copied off disk, and can't be used by a cracked copy that has no account.
- The app needs our server to run. A copy cut off from the network can't do its real work.
- The installer drops from about 1.3 GB to about 150 MB.
- We learn how the app is used without ever collecting user content.

**Non-goals, deliberately**

- **Stopping a skilled reverse engineer who holds a paid license.** Anything that runs on the user's machine can be copied by the user. The model has to be decrypted in memory to run, and someone with a debugger and a valid license can dump it. We make that expensive and short-lived (section 2); we don't pretend to prevent it.
- **Protecting the orchestration code or prompts.** Anyone can write better prompts. The value is in the trained models and how they fit together.
- **DRM, obfuscation, bytecode compilation, hardware fingerprinting.** Each one costs us debugging time and locks out paying users (a new GPU changes a fingerprint), and each buys hours at most against someone determined.

---

## 2. Threat model

| Attacker | Today | After this design |
|---|---|---|
| User copies models out of the install folder | Gets all of them: `resources/models/*.onnx` are plain files | Gets encrypted blobs, useless without a key |
| Someone reads the code | Gets the full original TypeScript with comments: five source maps ship inside `app.asar` (`background.js.map` alone is 4 MB) | Gets minified JS only; maps stripped (section 8.1) |
| Cracked copy passed around, no account | Fully works, offline | Can't decrypt models, so no chunking and no cast; the pipeline can't start |
| Cracker patches the login check out of the JS | Nothing to patch; there's no check | Still no key: keys only come from the server, for a valid license |
| Launches the app with `--inspect`, `NODE_OPTIONS` or `ELECTRON_RUN_AS_NODE` to read the key from memory | Works (the dev process runs with `--inspect=9292`) | Blocked by Electron fuses (section 8.2) |
| Swaps in a modified `app.asar` | Works | Refused by the asar integrity fuse (macOS/Windows) |
| **Skilled reverse engineer with one paid license dumps decrypted bytes from native memory** | n/a | **Not prevented.** Limited by: a new key per model version (a leak goes stale at the next fine-tune), device limits per license, and key issuance tied to an account we can revoke |

---

## 3. Decisions

**D1: Encrypted local models, not server-side inference.**
We considered running our models on our server, so the model never leaves it. That's the strongest protection, but bandwidth rules it out for the face detector. It runs at 1280 px on every panel, so server-side inference would mean re-uploading close to the whole chapter (about 60 MB) every time.

**D2: The chunker can move server-side later, cheaply.**
The chunker slides a 4000 px window down the strip in 2000 px steps (`yoloWindowHeight`, `yoloStride`) and letterboxes each window to 512×512 (`yoloImgsz`). For an 800 px-wide strip the model sees about **102×512 pixels per window**, so uploading only what the model sees costs about **1 MB per chapter**. The client already maps boxes back to full resolution (`computeLetterbox`). This is the fallback if the chunker ever leaks; see Phase 6. Not built now.

**D3: Kokoro TTS stays an unencrypted download.**
It's a public model. Its pool also runs up to `ttsParallelWorkers` sessions that share one memory-mapped file ("8 sessions measured at 1.51GB RSS against 1.48GB for 4", `workerPool.ts`). Loading from a decrypted buffer would give every worker its own copy.

**D4: Keys live in memory only.**
They're fetched after login on every launch and never written to disk. That's what makes the app need our server: no server, no key, no models. There's no offline grace period (product decision). Losing the connection mid-session doesn't kill work already running; see section 7.6.

**D5: Encrypted model files can be public, immutable URLs.**
The key is the secret, not the file. Content-addressed paths never change, so they cache forever. Host on a storage service with no download fees (Cloudflare R2 or similar): about 1.2 GB per install would cost real money on S3.

**D6: Don't write auth ourselves.**
Use a provider (section 6.3). Login and password handling are where home-made code turns into security incidents.

**D7: The app never downloads and runs code.**
Code updates go through `electron-updater` only. An app that fetches and executes JS at runtime behaves like malware, gets flagged by antivirus software, and is an exploitable hole.

---

## 4. Architecture

```
                           ┌──────────────── apps/api ────────────────┐
                           │ auth middleware (verifies access tokens)  │
 ┌── apps/desktop ──┐      │ GET  /v1/me        plan, entitlements     │
 │ login (browser + │─────►│ POST /v1/devices   register, device limit │──► Postgres
 │  PKCE deep link) │      │ GET  /v1/models    model list + keys      │
 │                  │      │ POST /v1/events    analytics batches      │
 │ model store      │      │ POST /v1/billing/webhook                  │◄── payment provider
 │  (userData)      │      └───────────────────────────────────────────┘
 │ decrypt → ORT    │
 │  (in worker)     │◄──── model files (.enc, public, immutable) ──── CDN (R2)
 │                  │                                                   ▲
 │ analytics outbox │                                                   │
 └──────────────────┘            apps/api/scripts/publish-model.ts ─────┘
                                 (encrypt, upload, register version)
```

Workspace layout:

```
apps/desktop/                  existing app
apps/api/                      new: HTTP API + model publishing script
packages/model-format/         new: .enc encrypt/decrypt, shared by BOTH apps
```

`packages/model-format` is justified even though it's small. Publishing (api) and loading (desktop) have to agree on the file format byte for byte, and one implementation used by both means they can't drift.

---

## 5. Model packaging

### 5.1 Inventory

| File | Size | Ours? | Delivery | Consumer |
|---|---|---|---|---|
| `facebubble.onnx` (RF-DETR 768; replaces `anime-face-detector.onnx`, now removed) | 116 MB | **Yes** (trained by us, Apache-2.0 code; labels from teachers incl. an AGPL face model, so publishing is a **counsel** item, plan 09) | **Encrypted** | `getFacebubblePool`, 1 thread |
| `panel_detector.onnx` (panel chunker: YOLOX-S 1280×256, our own labels, app 1.0.1+; replaced the AGPL `best.onnx`) | 36 MB | **Yes** (Apache-2.0 code, trained by us: `docs/training/panels.md`) | **Encrypted** | `getYoloPool`, 1 thread |
| `vision_model.onnx` (CLIP ViT-B/32 vision) | 352 MB | Public now, **fine-tune planned** | **Encrypted** | `getFaceEmbedPool`, 1 thread |
| `preprocessor_config.json` (CLIP) | 520 B | Tied to the CLIP version | Plain, same list entry as CLIP | `clip.worker.ts` |
| `kokoro-v1.0.onnx` | 326 MB | Public | Plain (D3) | `getKokoroPool`, N threads |
| `voices-v1.0.bin` | 28 MB | Public | Plain | `getKokoroPool` |
| `ppocrv5_det.onnx`, `ppocrv5_en_rec.onnx` (PP-OCRv5 mobile detector, PP-OCRv5 English mobile recognizer) | generated | Public, Apache-2.0 upstream | **Encrypted** | `getCleaningPool`, 1 thread |
| `ppocrv5_ko_rec.onnx` (PP-OCRv5 Korean mobile recognizer, ONNX conversion from monkt/paddleocr-onnx) | generated | Public, Apache-2.0 upstream | **Encrypted** | `getCleaningPool` (optional) |
| `anime_lama_fp32.onnx` (big-lama fine-tuned on manga/anime by dreMaz, MIT; built into Carve's Apache-2.0 fp32 LaMa ONNX graph) | generated | Public, MIT + Apache-2.0 | **Encrypted** | `getCleaningPool`, 1 thread |

The face detector and CLIP get encrypted from day one, even while still public. That way fine-tuned versions ship through the same path with no client change. Every encrypted model runs in a single-thread pool, so decrypting in memory costs one copy per model, not one per thread.

The OCR models' sources and deterministic conversion commands live in `apps/desktop/tools/models/build-cleaning-models.sh`; `anime_lama_fp32.onnx` is a weight refold whose script is not in the repo yet (see the script's header). Record the printed SHA-256 values, and the LaMa file's, in the release notes before invoking `publish:model`; the temporary Manga Cleaner export is never a release input.

### 5.2 Encrypted file format (`.enc`)

AES-256-GCM, Node's built-in `crypto`, no dependencies.

```
offset  size  field
0       4     magic "NRM1"            (format version; bump to change the layout)
4       12    IV, random per file
16      16    GCM auth tag
32      ...   ciphertext
AAD           "<name>@<version>"      (not stored; both sides derive it)
```

- **A new random 256-bit key for every model version.** Never reuse a key across versions; that's what makes a leaked key go stale (section 2).
- **The AAD binds the file to its list entry.** A file can't be swapped for another model or an older version: decryption fails.
- **GCM authenticates.** One flipped byte (tampering or a corrupt download) fails at `final()` instead of loading a broken model.

### 5.3 Constraints on exported models

- **Single-file ONNX only.** A model exported with external data (`.onnx` plus `.onnx.data`) can't be loaded from one buffer. Every current model is well under ONNX's 2 GB single-file limit; keep fine-tunes that way.
- The loader uses `InferenceSession.create(buffer: Uint8Array, options)`, which onnxruntime-common 1.27 has (checked).

### 5.4 Publishing a model version (`apps/api/scripts/publish-model.ts`)

1. Generate the key (32 random bytes) and IV (12 random bytes).
2. Encrypt with `packages/model-format`, AAD `"<name>@<version>"`.
3. Compute the sha256 **of the `.enc` file** (what the client downloads and verifies).
4. Upload to `models/<name>/<version>/<sha256>.enc` (immutable; long cache headers).
5. Insert a `model_versions` row: name, version, url, sha256, size, `min_app_version`, and the key **encrypted with `MODEL_KEY_MASTER`** (an env var to start; a KMS later).
6. Mark it active. Clients pick it up at next launch.

Plain files (Kokoro, CLIP's preprocessor config) take steps 3 to 6 with no key.

### 5.5 CLIP versions and stored vectors

`EMBEDDING_MODEL` in `main/features/cast/faceEmbedding.ts` already tags every stored vector. When the tag changes, the app re-embeds instead of mixing two sets of vectors that can't be compared. Today it's a hardcoded constant. It must become **the CLIP version from the model list**, so a fine-tuned CLIP triggers the existing re-embed path automatically. Reference images are local, so re-embedding needs no network beyond the model itself.

---

## 6. Backend: `apps/api`

### 6.1 Stack

**Built** (this replaces the original Node + Postgres sketch):
- **Cloudflare Worker** (Hono) at `narrator-api.dineshwar.me`.
- **D1** (SQLite), with the same Drizzle style and dialect as the desktop app.
- **Better Auth 1.7** for identity and OAuth.
- The Worker's code is deployed by wrangler (`deploy-api.yml`); everything else is provisioned by Terraform (`infra/`).

### 6.2 Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/v1/me` | access token | user, plan, entitlements, device count |
| POST | `/v1/devices` | access token | register this install `{deviceId, name, platform, appVersion}`; enforces the plan's device limit |
| DELETE | `/v1/devices/:id` | access token | free a slot (from Settings, or a web account page later) |
| GET | `/v1/models` | access token + registered device | model list; **keys only for models the plan includes** |
| POST | `/v1/events` | access token | analytics batch (section 9) |
| POST | `/v1/billing/webhook` | provider signature | **not built** (billing): subscription created, renewed or cancelled → `subscriptions` |
| DELETE | `/v1/me` | access token | account deletion (GDPR): user, devices, events |

`GET /v1/models` response:

```json
{
  "minAppVersion": "1.2.0",
  "models": [
    {
      "name": "panel-detector",
      "version": "2026.10.1",
      "file": "best.onnx",
      "url": "https://models.<domain>/models/panel-detector/2026.10.1/<sha256>.enc",
      "sha256": "…",
      "size": 80368400,
      "encrypted": true,
      "key": "<base64, 32 bytes>"
    },
    {
      "name": "kokoro",
      "version": "1.0",
      "file": "kokoro-v1.0.onnx",
      "url": "…",
      "sha256": "…",
      "size": 325532387,
      "encrypted": false
    }
  ]
}
```

Rate-limit `GET /v1/models` per device (for example 30 per hour). A client that normally calls it once per launch has no reason to hammer it. An abnormal rate is a signal worth logging.

### 6.3 Auth (built)

**Better Auth, self-hosted on the Worker.** We write no password, verification or reset code: login is Google or a
6-digit email code (Resend, sent from `narrator.dineshwar.me`), behind Cloudflare Turnstile. There are no passwords.

**Tokens**
- The access token is a **JWT** (EdDSA), valid for **15 min**. It's verified against the jwt plugin's **JWKS**.
  - Asymmetric signing is what lets the future LLM router verify tokens without being able to mint them.
  - Keys rotate every 90 days, with a 30-day grace period.
  - The middleware refetches the JWKS once on an unknown `kid`, throttled to one refetch per minute.
- The refresh token is valid for **30 days** and rotates on every use.
  - A replay outside the 30 s grace window revokes the whole token family.
  - Banning a user (admin plugin) also deletes their OAuth tokens.

**Desktop login flow** (RFC 8252):
- Authorization Code + PKCE, with a **loopback** redirect (`http://127.0.0.1:<random port>/callback`; the server
  matches loopback redirects on any port).
- `resource=<API_ORIGIN>` is sent on authorize and token; it's what makes the access token a JWT.
- **No custom URL scheme:** registration is unreliable on Linux, and another app can claim the scheme.
- **No token ever travels in a URL.** Only a one-time code does, and it's useless without the verifier, which
  never leaves the main process.

The sign-in page lives on the web app (`narrator.dineshwar.me/sign-in`); its client resumes the authorize step
after sign-in. The web app itself uses a host-only cookie session on the API, with an Origin check on
cookie-authenticated writes (Hono's `csrf()` ignores JSON).

### 6.4 Data model (D1; built unless marked)

```
Better Auth      user (+role/banned), account, session, verification, jwks,
                 oauth_client, oauth_refresh_token, oauth_access_token, oauth_consent, oauth_resource
devices          id (client uuid), user_id, name, platform, arch, app_version,
                 first_seen, last_seen, last_ip, last_country, revoked_at
audit_log        user_id, device_id, kind (login/logout/device_added/device_removed/
                 device_limit_hit/country_jump), ip, country, at, meta
events           id (client uuid → retries dedupe), user_id, device_id, name, props, client_ts, received_at
model_versions   BUILT (migration 0003; see docs/api/model-delivery.md)
subscriptions, plans      NOT BUILT (billing)
```

The device rules are built: at most **2** active devices, and at most **3** removals per rolling 30 days.
Beyond that the API returns 409 or 429. A `country_jump` (two countries within an hour) is flagged
in `audit_log` but never blocked.

### 6.5 Entitlements

A plan decides three things:

- which models get keys,
- how many devices can be registered,
- optional quotas.

**No active subscription means `/v1/models` returns no keys.** Every other check in the app can be patched; this one can't, because it's on our server.

---

## 7. Desktop changes: `apps/desktop`

### 7.1 Session and tokens (built: `main/features/account/`)

- **The refresh token** is sealed with `safeStorage` via `sealSecret` into `app_settings`. Settings warns when the
  Linux `basic_text` backend means it isn't really encrypted.
- **The access token** stays in memory only. It refreshes single-flight when less than 2 min remain, and the
  rotated token is stored before use.
- **Device id:** a random UUID in `app_settings`, not a hardware fingerprint.
- **Two gates.** Auth is on when packaged, and off in dev unless `NARATOR_AUTH=on`.
  - **Starting a pipeline run** requires `signed_in`.
  - **Every paid API key read** (`getApiKey()`, which all paid calls go through) requires `signed_in`, or `offline`
    after this launch already verified the session. A network blip therefore never kills a running stage, but
    offline-since-launch still blocks.

### 7.2 Model store: `main/features/models/store.ts` (built; planned as `main/ml/modelStore.ts`)

1. After login, fetch `/v1/models`. If `minAppVersion` is newer than the app, block and send the user to update (section 10).
2. For each entry, check whether `userData/models/<name>/<version>/<file>[.enc]` exists with a matching sha256.
3. Download missing files: resumable with HTTP `Range`, into `storage/tmp`, verify sha256, then rename atomically into place (the same write pattern `StorageService` already uses). Delete older versions of the same model afterwards.
4. Report progress through a tRPC subscription. The first-run screen shows total progress (about 1.2 GB).
5. Keep the keys in a main-process `Map<name, Buffer>` for the session only.

**Where stages wait:** a stage that needs a model waits until that model is ready, so chunking (80 MB) can start before the face detector (390 MB) finishes. The first version can simply download everything before enabling the pipeline; per-stage waiting is a refinement.

### 7.3 `modelPath()` and dev mode

- **Packaged:** models resolve under `userData/models/`, no longer under `process.resourcesPath/models`.
- **Dev (`!app.isPackaged`):** keep reading the plain files from `resources/models/`, as today. Dev keeps working without the API, and the LFS workflow for model files is unchanged.
- The worker decides between "plain path" and "encrypted path plus key". The only difference is how it gets the bytes.

### 7.4 Decrypting in the worker

`workerData` changes from `{ modelPath }` to `{ model: { path, key?, aad? } }`. `yolo.worker.ts` and `clip.worker.ts` load through the shared package:

```ts
// packages/model-format: sketch
import { createReadStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { createDecipheriv } from 'node:crypto'

export async function decryptModel(encPath: string, key: Buffer, aad: string): Promise<Buffer> {
  const fh = await open(encPath, 'r')
  const header = Buffer.alloc(32)
  await fh.read(header, 0, 32, 0)
  await fh.close()
  if (header.subarray(0, 4).toString('latin1') !== 'NRM1') throw new Error(`${encPath}: not an NRM1 model`)

  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(4, 16))
  decipher.setAAD(Buffer.from(aad))
  decipher.setAuthTag(header.subarray(16, 32))

  const chunks: Buffer[] = []
  for await (const chunk of createReadStream(encPath, { start: 32 })) chunks.push(decipher.update(chunk))
  chunks.push(decipher.final()) // throws on a wrong key, wrong AAD or any tampered byte
  return Buffer.concat(chunks)
}
```

Streaming keeps peak memory near one plaintext copy, not ciphertext plus plaintext (780 MB for the face detector). AES-GCM with hardware AES runs well over 1 GB/s, so decryption adds a fraction of a second per model.

**`ManagedSession` reopens.** `main/ml/session.ts` reopens a session on CPU when a GPU provider fails mid-run (the WebGPU-on-AMD case). A reopen needs the model bytes again. So `openSession` should take a **byte source**, `() => Promise<string | Uint8Array>` (a path for plain files, `decryptModel(...)` for encrypted ones), rather than holding on to the plaintext. After `InferenceSession.create(bytes)` returns, drop the reference so the buffer can be freed.

The key sits in worker memory as well as main-process memory. That's the same exposure (one process), and the fuses in section 8.2 guard both.

### 7.5 Installer

Remove the `resources/models → models` entry from `extraResources` in `electron-builder.yml`. Keep `drizzle` there. After this change the Linux build contains no `.onnx` at all; verify with `find dist/linux-unpacked -name '*.onnx'`, which should print nothing.

### 7.6 Gating stages

- Starting a stage that uses a protected model requires a valid access token (refresh on demand) and the model's key in memory.
- **If the refresh fails** (offline or revoked): **new** stages are blocked with a clear message. A stage that's already running finishes, because its session is already open. Losing wifi mid-chapter must not waste the work.
- Stages that only make LLM calls with the user's own keys (vision, narration) are covered by the same rule. The app as a whole requires a session.

These are client-side checks and can be patched. That's acceptable: without a key a patched client still has no models. They exist to give honest users a clear state and message.

### 7.7 Analytics outbox

A local SQLite table `analytics_outbox (id, name, props_json, client_ts)`, written in the same transaction as the thing it records where that's natural. It flushes in batches of up to 200 events to `/v1/events`: every 5 minutes, on quit, and after login. It's capped (for example 10,000 rows, oldest dropped) so a device that never reconnects doesn't grow forever.

---

## 8. Packaging hardening

Both parts are packaging config only, with no runtime code change. They can ship before anything else (Phase 0).

### 8.1 Strip source maps

Nextron builds the main process with `devtool: "source-map"`, so these ship today:

```
app/background.js.map              4.0 MB
app/ml/workers/kokoro.worker.js.map
app/ml/workers/clip.worker.js.map
app/ml/workers/yolo.worker.js.map
app/preload.js.map
```

Fix: exclude them in `electron-builder.yml` `files`, not in webpack:

```yaml
files:
  - from: .
    filter:
      - package.json
      - app
      - "!app/**/*.map"
```

The maps still exist in the local `app/` after a build, so production stack traces from the same build can be decoded on our machine. They just don't ship.

### 8.2 Electron fuses

Fuses are switches built into the Electron binary at package time; electron-builder 26 applies them from config (`electronFuses`, checked in app-builder-lib 26.15.3's config types):

```yaml
electronFuses:
  runAsNode: false                             # ELECTRON_RUN_AS_NODE can't turn the app into plain node
  enableNodeOptionsEnvironmentVariable: false  # NODE_OPTIONS=--inspect / --require ignored
  enableNodeCliInspectArguments: false         # Narator.exe --inspect ignored
  enableEmbeddedAsarIntegrityValidation: true  # modified app.asar refused (macOS/Windows)
  onlyLoadAppFromAsar: true                    # can't drop an unpacked app/ folder next to it
  enableCookieEncryption: true
```

- **Checked safe:** nothing in `main/` launches the app as a separate Node process (no `ELECTRON_RUN_AS_NODE`, `process.execPath` or `fork` use), so `runAsNode: false` breaks nothing. Piscina uses worker threads, not processes.
- **Fuses only affect the packaged binary.** `pnpm dev` keeps `--inspect=9292` and CDP.
- **The asar integrity check isn't available on Linux.** On macOS it only really protects a signed app (section 10).
- **Verify after enabling:** the packaged app boots and runs a chapter, and `./Narator --inspect=9999` does **not** open a debugger port.

---

## 9. Analytics

### 9.1 Rules

1. **Never collect content:** no prompts, narration text, images, file paths or series titles. Only counts, durations, ids, model names and error classes.
2. **Disclosed, with a switch in Settings.** **Decided: on by default (opt-out)**, disclosed on `narrator.dineshwar.me/privacy`. Re-enabling never uploads what happened while it was off.
3. **Pseudonymous:** events carry `user_id` and `device_id` and nothing personal.
4. **Batched and offline-safe:** through the outbox in section 7.7.

### 9.2 Events

| Event | Props |
|---|---|
| `app_started` | app version, OS, arch, GPU provider in use |
| `login` | method |
| `model_download_completed` | name, version, bytes, seconds, resumed (bool) |
| `stage_completed` | stage, seconds, counts (panels, faces, clips), model versions |
| `stage_failed` | stage, error **class/code only** (messages can contain paths) |
| `review_checkpoint` | stage, seconds until the user continued |
| `llm_call` | provider, model id, tokens in/out, latency, ok (**no** prompt or response) |
| `chapter_exported` | duration seconds, clip count, render seconds |

### 9.3 Corrections as training data (separate opt-in, later)

When a user fixes a panel box or renames a face group, they're labelling data for us. Those corrections are exactly what fine-tuning the chunker and face detector needs. Collect them under a **separate, explicit** opt-in.

The pages themselves are third-party copyrighted works: box and label corrections are safe to keep, but storing the images needs its own legal decision first.

### 9.4 Where events are stored

**Built:** the `events` table in D1, fed by `POST /v1/events`.
- **Desktop side:** an `analytics_outbox` plus the `llm_calls` ledger, synced by id watermark (§7.7).
- **Event names:** `app_started`, `stage_completed`, `stage_failed` and `llm_call`. `telemetryEvents.ts` is the
  single allowlist of what's sent.
- **Querying:** with `wrangler d1 execute --remote`. PostHog can take the same event names later if dashboards are needed.

---

## 10. App updates and signing

- `electron-updater` (part of electron-builder) with a `generic` provider pointed at our CDN.
- **macOS: auto-update requires a signed, notarized app.** There's no Apple Developer account today ($99/year), so mac users would update by hand. Treat the account as a launch requirement once the app is sold.
- **Windows:** auto-update works unsigned, but SmartScreen warns on every install. A code-signing certificate removes that.
- `minAppVersion` in the model list forces an update when a model or format change needs newer client code.

---

## 11. Rollout plan

Each phase ships on its own and ends with a check that proves it works. For anything touching dependencies or packaging, **boot the packaged app**: nextron sets `ELECTRON_BUILDER_ALLOW_UNRESOLVED_DEPENDENCIES`, so a missing module never fails the build, only the launch (see CLAUDE.md, Monorepo).

**Phase 0: packaging hardening** (section 8)
- Strip source maps; add fuses.
- ✔ No `.map` files in `app.asar`; `--inspect` ignored by the packaged binary; packaged app runs a chapter.

**Phase 1: API skeleton and auth**
- `apps/api` with the provider-based JWKS middleware, `/v1/me`, `/v1/devices`, Postgres schema.
- Desktop: `features/account`, PKCE login through the system browser, refresh token in `safeStorage`, device registration.
- ✔ Log in from the packaged app; a device over the limit is rejected; killing the refresh token logs the app out.

**Phase 2: encrypted model delivery**
- `packages/model-format` plus `tools/checks/modelFormat.check.ts`: round trip; a flipped byte, a wrong key and a wrong AAD must each throw.
- `publish-model.ts`; `/v1/models`; desktop `modelStore` and first-run download screen; workers load from bytes; `ManagedSession` reopens from a byte source.
- `EMBEDDING_MODEL` comes from the CLIP version in the list.
- Remove `resources/models` from `extraResources`.
- ✔ Fresh install downloads everything and runs a chapter. A corrupted download is rejected by sha256. A tampered `.enc` is rejected by GCM. `find <userData> -name '*.onnx'` shows only Kokoro. No subscription means no keys, so the pipeline refuses to start.

**Phase 3: gating and offline behaviour** (section 7.6)
- ✔ With the network off at launch, the pipeline is blocked. With the network dropped mid-stage, the running stage finishes and the next one is blocked.

**Phase 4: analytics** (section 9)
- ✔ Events arrive batched; the outbox survives offline and restarts; the Settings switch stops collection.

**Phase 5: billing, updates, signing**
- Payment provider webhook to `subscriptions`; `electron-updater`; signing certificates.

**Phase 6 (only if the chunker leaks): server-side chunker**
- `POST /v1/chunk` taking the letterboxed windows (about 1 MB per chapter, D2) and returning boxes; the client maps them back as today. No other stage changes.

---

## 12. Open decisions

| # | Decision | Options | Leaning |
|---|---|---|---|
| 1 | Auth provider | Supabase Auth / Clerk / self-hosted Better Auth | **Decided: Better Auth, self-hosted** |
| 2 | API hosting and database | Fly / Railway / Render; Postgres | **Decided: Cloudflare Workers + D1; web on Vercel; Terraform in HCP** |
| 3 | Model CDN | Cloudflare R2 / Backblaze B2 / S3 + CloudFront | R2 (free downloads) |
| 4 | Payments | Stripe / Lemon Squeezy / Paddle (the latter two handle sales tax) | none yet |
| 5 | Analytics store | own `events` table / PostHog | **Decided: own D1 table** |
| 6 | Plans | device limit, which models per tier, quotas | 2 devices / 3 swaps per 30 days built; tiers not yet |
| 7 | Analytics consent | opt-in / opt-out with disclosure | **Decided: opt-out, disclosed** |
| 8 | Behaviour when offline at launch | hard block (current decision) / short grace | **Built: hard block at launch; running work survives a blip** |

---

## 13. Known traps

- **Kokoro must stay a plain file.** Loading it from a buffer gives each of the N TTS workers its own copy (D3).
- **Single-file ONNX only** for encrypted models (5.3).
- **Stored CLIP vectors from different versions can't be compared.** Rely on `EMBEDDING_MODEL` coming from the model list (5.5), never on a hardcoded tag, once models are delivered.
- **`ManagedSession` reopens need the bytes again.** Pass a byte source, not a buffer (7.4).
- **Linux `safeStorage` may not encrypt** (the `basic_text` backend). `secrets.ts` already detects it; reuse that for the refresh token.
- **Fuses and dev tooling:** fuses only apply to the packaged app. Any future tooling that runs the *packaged* binary as Node (`ELECTRON_RUN_AS_NODE`) stops working by design.
- **Never log a key.** Not in `main.log`, not in errors, not in analytics. Add a check that greps the logger output of a model-loading test for the key bytes.
