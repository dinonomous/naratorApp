# Model delivery

This document covers how the API hands ML models to the desktop app: the manifest and version selection in `apps/api/src/services/models.ts` (served by `routes/models.ts`), wrapped decryption keys, the R2 blob route with Range support, the audit/rate/flag rules, and the publisher script `apps/api/scripts/publish-model.ts`.

## Key files

| Path | Role |
|---|---|
| `apps/api/src/routes/models.ts` | `GET /v1/models` and `GET /v1/models/:name/:version/blob`, Range handling |
| `apps/api/src/services/models.ts` | Manifest selection, rate limit, download audit and flag |
| `apps/api/src/utils/version.ts`, `utils/crypto.ts` | Version compare, key unwrap |
| `apps/api/scripts/publish-model.ts` | Encrypts, uploads to R2, inserts/deactivates `model_versions` rows |
| `apps/desktop/main/ml/modelFormat.ts` | `.enc` format, `encryptModel`, `modelAad`, `wrapKey` (the publisher imports it; the desktop decrypts with it) |
| `apps/desktop/main/features/models/` | The client: manifest fetch, download, sha256, key handling |
| `apps/api/src/db/schema.ts` | `model_versions` table |
| `apps/api/tests/models.test.ts` | Tests for everything below |
| `../LICENSING.md` (section 5) | Why models are encrypted and the format spec |
| `../INFRA.md` ("Publishing models") | The credential and command runbook |

## Why it works this way

The installer ships no models. After sign-in the desktop downloads them. Ours are AES-256-GCM encrypted in a private R2 bucket; the per-model **key** is only returned by `/v1/models` to a signed-in, registered device (which, during the beta, means an invited account). Kokoro, a public model, is registered by external URL and unencrypted. Keys are wrapped at rest in D1 so a database leak alone does not disclose them; the wrapping master is a Worker secret.

## Manifest: `GET /v1/models`

Order of operations in the handler:

1. `requireUser`, `requireDevice`.
2. **Bearer only.** A cookie session gets `403 bearer_required`. `requireDevice` skips cookie callers, so this check is what keeps keys away from the web app.
3. `X-App-Version` must match `^\d+(\.\d+)*$`, else `400 invalid_app_version`.
4. **Rate limit** (audit-backed, per device): count `models_fetched` rows for this device in the last hour. At 30 or more, insert `models_rate_limited` and return `429 rate_limited` (the 31st call in an hour).
5. Insert a `models_fetched` audit row.
6. If `X-App-Version < MIN_APP_VERSION` (env var): return `{ minAppVersion, updateRequired: true }`, no models. Note that step 5 already ran, so update-required replies count toward the rate limit.
7. Select every `model_versions` row with `active = 1`; **skip rows whose `min_app_version` is above the app's version**; keep the highest `version` per `name`.
8. Build the response, unwrapping keys for encrypted rows.

Response: `{ minAppVersion, models: [{ name, version, file, url, sha256, size, encrypted, key? }] }`.

| Field | Source |
|---|---|
| `url` | `${API_ORIGIN}/v1/models/<name>/<version>/blob` if the row has `r2_key`; otherwise the row's own `url` (external host) |
| `sha256`, `size` | Of the bytes actually served (the `.enc` file when encrypted). The client verifies the download against `sha256` whatever the source |
| `key` | Base64 32-byte key, present only when `encrypted` and a wrapped key exists |
| `minAppVersion` | The global `MIN_APP_VERSION` var, echoed for the client |

### Version selection

Two independent floors:

- `MIN_APP_VERSION` (`wrangler.toml` var): the whole app must be at least this, or it gets `updateRequired` and nothing. Use it to retire old model versions: once raised, delete old R2 objects only if no app at or above the floor could still receive them.
- `model_versions.min_app_version` (per row, set with `--min-app`): "this model needs an app at least this new" (for example a model exported for a newer runtime). An older app keeps receiving the newest version it is **allowed** to have. If the app clears none of a name's rows, that model is simply absent from the manifest.

Versions compare **numerically, dot by dot** (`2026.10.1` is newer than `2026.9.1`), with missing parts as 0. `isValidVersion` rejects anything that is not digits and dots (no `-beta`, no `v` prefix). The publisher enforces the same shape for `version` and `--min-app`.

Only the newest version's key is issued. Once a newer version is published, a client still holding the old file waits for the new download rather than getting a key for the old one.

## Key wrapping (`MODEL_KEY_MASTER`)

- Publisher: generates a random 32-byte key per publish, encrypts the model with it (additional authenticated data `modelAad(name, version)`, so a blob cannot be swapped to a different name/version), then stores `wrapKey(key, master)` in `model_versions.wrapped_key`.
- Wire format of a wrapped key: base64 of `iv (12 bytes) || ciphertext || tag`, AES-256-GCM (WebCrypto layout) under the master key.
- API: `unwrapModelKey` imports `MODEL_KEY_MASTER` (base64, must be 32 bytes) and decrypts each row on every manifest call, returning the key as base64.
- The unwrap code is intentionally duplicated in the Worker rather than imported from the desktop's `modelFormat.ts`, which uses `node:fs`. The two sides only need to agree on the wire format; the test `a returned key round-trips` pins it.
- **Never change `MODEL_KEY_MASTER` in production.** Every stored `wrapped_key` becomes undecryptable and the manifest starts failing.

## Blob route: `GET /v1/models/:name/:version/blob`

1. `requireUser`, `requireDevice`, bearer only (`403 bearer_required`).
2. Look up the row by `(name, version)`. `404 not_found` if missing, if it has no `r2_key` (external), **or if `active = 0`**: a deactivated version is withdrawn, so no bytes as well as no key.
3. `MODELS.get(r2Key, { range: <request headers> })`: R2 parses the `Range` header itself. Missing object gives `404`.
4. Write a `model_download` audit row with `meta {name, version, rangeStart}` (`rangeStart` 0 for a non-ranged request; for a range, the resolved byte offset, including suffix ranges `bytes=-N`).
5. **Flag heavy use, never block it.** Count `model_download` rows for this device and this model name in the last 24 hours (a `json_extract` on `meta.name`); if more than 10, insert `model_download_flag` with `{name, count}`.
6. Respond. Always: `ETag: "<sha256>"`, `Accept-Ranges: bytes`, `Cache-Control: private, no-store`. Ranged: `206`, `Content-Length` = range length, `Content-Range: bytes <start>-<end>/<row.size>`. Otherwise `200`, `Content-Length: row.size`.

The blob is served through the Worker (not a public R2 URL) so that auth, device checks and audit logging apply to every byte, and so the bucket can stay private.

## Publisher: `apps/api/scripts/publish-model.ts`

Run with `pnpm -C apps/api publish:model <args>` (script: `node scripts/publish-model.ts`, which relies on Node's TypeScript stripping; CI runs Node 24). Paths are relative to `apps/api`, the script's working directory.

| Mode | Command shape | What it does |
|---|---|---|
| Encrypted (default) | `publish:model <name> <version> <file> [--min-app X] --local\|--remote` | Reads `MODEL_KEY_MASTER`; random key; `encryptModel` to a temp `model.enc`; sha256 and size of the **encrypted** file; R2 key `models/<name>/<version>/<sha256>.enc`; upload; `wrapKey`; INSERT row with `encrypted = 1` |
| Plain | add `--plain` | No encryption or master needed; key `...<sha256>.bin`; row with `encrypted = 0`, `wrapped_key` NULL |
| External URL | `publish:model <name> <version> <file> --url <external> [--min-app X] ...` | Uploads nothing. Hashes the **local** copy of the file for `sha256`/`size`; row has `r2_key` NULL, `url` set, `encrypted = 0`. Used for Kokoro from its GitHub release |
| Deactivate | `publish:model --deactivate <name>@<version> --local\|--remote` | `UPDATE model_versions SET active = 0 ...` |

Rules: exactly one of `--local` / `--remote`; `name` matches `^[a-z0-9-]+$`; `version` and `--min-app` match `^\d+(\.\d+)*$`; `--min-app` defaults to `0.0.0`; the `file` column stores only the basename.

### Local vs remote

| | `--local` | `--remote` |
|---|---|---|
| R2 upload | `wrangler r2 object put narator-models/<key> --file <path> --local` | S3-compatible **multipart** upload to `https://<CLOUDFLARE_ACCOUNT_ID>.r2.cloudflarestorage.com/narator-models/<key>` via `aws4fetch`, 64 MB parts; aborts the multipart upload on failure |
| Size limit | **300 MB**: wrangler's `r2 object put` refuses larger files, so the script errors before uploading (use `--remote`) | None practical |
| D1 write | `wrangler d1 execute narator --local --command <sql> -y` | `wrangler d1 execute narator --remote --env production --command <sql> -y` |
| Master key | `MODEL_KEY_MASTER` env, else parsed from `apps/api/.dev.vars` | `MODEL_KEY_MASTER` env only; export it from the root `.env` (read by key name; never cat the file) |
| Credentials | none | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_API_TOKEN` (deploy token) for the D1 write. Sources: [../INFRA.md](../INFRA.md) |

The 300 MB cap is why the third-party 325 MB Kokoro model is registered by URL and why large encrypted models must go through the S3 multipart path.

### Publisher gotchas

- **Republishing an existing `(name, version)` fails** on the unique index after the upload already happened, leaving an orphan R2 object. Deactivating does not free the pair: bump the version instead.
- **The master is read before any upload** so a missing/short master fails fast; it must decode to exactly 32 bytes.
- **Order is upload, then D1 insert.** A failure between them orphans the R2 object but never publishes a row pointing at missing bytes.
- **The script imports `apps/desktop/main/ml/modelFormat.ts` by relative path**; Node prints one `MODULE_TYPELESS_PACKAGE_JSON` warning, which is expected.
- **SQL is built with string interpolation** (`sqlString` doubles single quotes) and sent via `--command`; inputs are constrained by the regexes above, and this is an operator tool, not an endpoint.

## Gotchas

- **Every manifest call decrypts every key.** A single corrupt `wrapped_key` (or a wrong master) makes the whole manifest fail, not just one model.
- **Range requests are individual audit rows.** A resumed download made of many `Range` requests raises the 24-hour count toward the flag threshold (10) faster than one whole-file GET would. The flag is informational.
- **`Content-Length` on a 200 comes from the D1 row**, not R2's object size; a row whose `size` disagrees with the stored object is a publisher bug.
- **An unsatisfiable `Range`** is not handled explicitly by the route; behaviour is whatever R2 returns.
- **Rate-limited attempts also write audit rows** (`models_rate_limited`), one per rejected call.
- Entitlement is currently "any signed-in, unbanned user with a registered device" (`ponytail` comment in the file); a plan filter is planned with billing.
