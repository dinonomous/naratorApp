# YouTube connector — implementation reference

Companion notes to [38](38-connectors.md) and the first real adapter. Everything here was fetched from Google's
own docs on 2026-12-31; sources at the bottom. Anything marked **⚠ stale in 34** differs from
[34](34-youtube-publishing.md) and supersedes it.

## 1. Auth (OAuth 2.0, desktop / installed app)

- Create a **Desktop app** OAuth client in Google Cloud. Desktop clients are public clients: no secret can be
  kept; use **PKCE (S256)** always. `client_secret` is optional at both exchange and refresh per Google's docs —
  test without it; embed it only if Google refuses (and say so in the spec's app-credential fields).
- Authorize URL: `https://accounts.google.com/o/oauth2/v2/auth`
  - `client_id`, `response_type=code`, `scope`, `redirect_uri`, `state`, `code_challenge`,
    `code_challenge_method=S256`, `access_type=offline`, `prompt=consent` (needed to force a refresh token on
    re-consent; otherwise Google only returns it on the first authorization), optional `login_hint`.
- **Loopback redirect** `http://127.0.0.1:<random port>` is the supported desktop flow and remains supported for
  the Desktop app client type (deprecation only hits Android/iOS/Chrome). Custom URI scheme and OOB paste flow are
  deprecated/unsupported. Listen on loopback, verify `state`, return a "you can close this tab" page.
- Token endpoint: `POST https://oauth2.googleapis.com/token` (form-encoded)
  - code exchange: `grant_type=authorization_code`, `code`, `code_verifier`, `client_id`, `client_secret`
    (optional), `redirect_uri` → `access_token`, `expires_in` (~3600 s), `refresh_token`, `scope`.
  - refresh: `grant_type=refresh_token`, `refresh_token`, `client_id`, `client_secret` (optional) →
    new `access_token` + `expires_in`; may return a new `refresh_token` — if present, store it (replace old).
  - revocation: `POST https://oauth2.googleapis.com/revoke` with the token (disconnect = revoke + delete local).
- Refresh token can die: Testing-mode 7-day expiry, 6 months unused, user revoked, password change with Gmail
  scopes, >100 live refresh tokens per Google account per client ID, time-based access expiry. Refresh returns
  `invalid_grant` in all those cases → connection status `needs_reauth`, don't retry.
- **Scope**: `https://www.googleapis.com/auth/youtube.force-ssl` covers every call below (upload, update, delete,
  thumbnail, captions, playlists, channels.list). `youtube.upload` only covers upload + thumbnail; captions and
  playlists require `force-ssl`. Request the single `force-ssl` scope.
- **Publishing status / verification** (cuts both ways for BYOK):
  - Testing: up to 100 listed test users, authorizations expire after **7 days** (warning screen). Fine for dev.
  - Published, unverified: any user, but "unverified app" warning and a hard cap of 100 users; sensitive scopes
    (YouTube scopes are sensitive) need verification: verified domain, privacy policy on same domain, per-scope
    justification, English demo video, review ≤ ~10 days.
  - User's own developer project means the user owns that verification burden — the wizard must explain the
    Testing 7-day caveat up front so a weekly reconnect isn't a mystery.

## 2. Endpoints per capability (Data API v3, REST, bearer token)

Base: `https://youtube.googleapis.com` (a.k.a. `www.googleapis.com`); upload host prefix
`/upload/youtube/v3/...`. All calls count against quota including invalid ones.

### `validateConnection` / channel info
- `GET /youtube/v3/channels?part=snippet,status,contentDetails&mine=true` → channel `id`, `snippet.title`,
  `snippet.thumbnails`, `status.longUploadsStatus` (`allowed | eligible | disallowed`), `contentDetails
  .relatedPlaylists.uploads`. Empty list = Google account has no YouTube channel
  (`youtubeSignupRequired` on upload).
- Long uploads (>15 min) and custom thumbnails need `longUploadsStatus === 'allowed'` (otherwise send to
  `youtube.com/verify`).

### `listTargets`
- Channel itself is the target (`channels.list mine=true`, above). Playlists:
  `GET /youtube/v3/playlists?part=snippet,status&mine=true&maxResults=50` (paged, 1 unit/page).

### `publishVideo` — resumable upload
1. Start session: `POST /upload/youtube/v3/videos?uploadType=resumable&part=snippet,status[&notifySubscribers]`
   - Headers: `Authorization: Bearer …`, `Content-Type: application/json`,
     `X-Upload-Content-Type: video/mp4`, `X-Upload-Content-Length: <bytes>`.
   - Body `Video` resource: `snippet.{title, description, tags[], categoryId}`, `status.{privacyStatus,
     publishAt?, selfDeclaredMadeForKids, containsSyntheticMedia?}`.
   - Response `200` with `Location: <session URI>`. **Persist the session URI before sending bytes** (treat as
     secret); losing it means a new upload.
   - `status.privacyStatus` defaults to `public` if omitted — always send it. `selfDeclaredMadeForKids` must be
     set (COPPA); `madeForKids` is read-only. `publishAt` (ISO 8601) only with `privacyStatus: private` and only
     if never published.
   - `status.containsSyntheticMedia`: write-only boolean for "Altered or Synthetic content" disclosure; echoed in
     write responses but **not** returned by `videos.list`. Store what we sent.
2. PUT bytes: `PUT <session URI>` with `Content-Type: video/mp4`, `Content-Range: bytes start-end/total`.
   - `308 Resume Incomplete` + `Range: bytes=0-N` → continue at N+1 (no `Range` = 0 bytes kept).
   - `200`/`201` with `Video` resource (has `id`) → done. `201` means bytes received, **not** published/processed.
   - Chunks: every chunk but the last a multiple of 256 KiB, same size (8 MiB suggested), one status query first.
   - Resume: empty `PUT` with `Content-Range: bytes */TOTAL`. `404` → session expired, restart from byte 0
     (no video was created). If the last byte was sent and response lost, a video may already exist — check the
     channel's recent uploads before re-uploading.
   - Retry 5xx/network with backoff honoring `Retry-After`; other 4xx permanent.
   - Max file 256 GiB. 100 uploads/min/project rate limit.
3. After upload, poll `GET /youtube/v3/videos?part=status,processingDetails&id=<videoId>`:
   - `status.uploadStatus`: `uploaded | processed | failed | rejected | deleted`; `failureReason`
     (`conversion | invalidFile | emptyFile | tooSmall | codec | uploadAborted`); `rejectionReason` (`copyright |
     inappropriate | duplicate | termsOfUse | uploaderAccountSuspended | length | claim | ...`).
   - `processingDetails.processingStatus`: `processing | succeeded | failed | terminated`.

### `updateMetadata`
- `PUT /youtube/v3/videos?part=snippet,status` — body must include `id`.
- **Wipe hazard**: omitted fields are cleared/reset. `snippet` update requires both `title` and `categoryId`;
  omitting `description`/`tags` clears them; `snippet.defaultAudioLanguage` resets to `en-US`; `status.embeddable`
  and `publicStatsViewable` reset to `false`; `license` resets to `youtube`. Omitted `privacyStatus`,
  `selfDeclaredMadeForKids`, `containsSyntheticMedia`, `defaultLanguage`, `recordingDate` are preserved. For
  forced-private/members-only videos, re-send current `privacyStatus` or get `403 forbiddenPrivacySetting`.
  → Read the current `snippet`/`status` with `videos.list` first, merge changes, send both parts complete.
- Title change blocked while a "Test & Compare" title test runs (`failedPrecondition
  UPDATE_TITLE_NOT_ALLOWED_DURING_TEST_AND_COMPARE`). `409 conflict` → retry.

### `setThumbnail` (part of publish/update options)
- `POST /upload/youtube/v3/thumbnails/set?videoId=<id>` with raw image bytes (`image/jpeg` or `image/png`).
- Limits: 50 MiB max (2 MiB for Movies-category videos), ≥4 bytes. Recommended 1280×720 JPEG q90.
- Requires verified channel for custom thumbnails; `403 forbidden` otherwise. Shorts: call only after
  `processingDetails.processingStatus === 'succeeded'`, or it may not apply.
- `429 uploadRateLimitExceeded` exists.

### `addCaption` (part of publish options)
- Upload endpoint: `POST /upload/youtube/v3/captions?part=snippet` (multipart/related JSON + file, or
  `uploadType=multipart`); body `Caption.snippet.{videoId, language, name, isDraft?}` — only those fields allowed.
  `name` ≤ 150 UTF-8 bytes. File must contain timing (SRT works; `sync` parameter deprecated). Max 20 MiB (over that
  → `503 backendError`; >100 MiB `413`). Duplicate same `language` + `name` → `409 captionExists` (delete/rename).
- Needs `youtube.force-ssl` (not `youtube.upload`). Videos ≤ ~100 MiB caption files; our SRTs are tiny.

### Playlists
- `POST /youtube/v3/playlists?part=snippet[,status]` — `snippet.title` required; `status.privacyStatus` defaults
  `private`.
- `POST /youtube/v3/playlistItems?part=snippet` — `snippet.playlistId` + `snippet.resourceId.{kind:
  "youtube#video", videoId}`. `position` only for manually-sorted playlists. Already in playlist → `409
  videoAlreadyInPlaylist`. Can't target the uploads playlist (`playlistOperationUnsupported`).

### `getPublication` / `deletePublication`
- Read: `GET /youtube/v3/videos?part=snippet,status,processingDetails&id=<id>` (owner only for processingDetails).
- Delete: `DELETE /youtube/v3/videos?id=<id>` (50 units), or `videos.update` to private/unlisted.

## 3. Limits the FE schema/validators must enforce

| Field | Limit (docs 2026-12-31) |
|---|---|
| `snippet.title` | ≤ 100 chars; no `<` or `>` |
| `snippet.description` | ≤ 5,000 chars (docs say characters; 34 said bytes — verify live, keep byte count as guard if it passes Google) |
| `snippet.tags` | ≤ 500 chars total counting single-space separators; tags with spaces count as quoted (+2); tags >100 chars, 1-char ASCII/Latin-1 tags, duplicates silently dropped |
| `snippet.categoryId` | valid category id (fetch `videoCategories.list?part=snippet&regionCode=…` or ship a short list) |
| thumbnail | JPEG/PNG, ≥4 bytes, ≤50 MiB (≤2 MiB Movies), recommended 1280×720 |
| caption | timed SRT, `name` ≤150 UTF-8 bytes, ≤20 MiB, unique (language, name) |
| upload file | ≤256 GiB, `video/*` or `application/octet-stream` |

## 4. Quota (per Google Cloud project, shared by all channels using it; resets midnight PT)

**⚠ stale in 34** — plan 34 says upload = 1,600 units of 10,000. Current (since 2025-12-04 cost cut, 2026-06-01
separate buckets):

| Bucket | Default/day | Notes |
|---|---|---|
| `videos.insert` | 100 calls, **1 unit each**, 100/min | own bucket, does not touch the 10k units |
| `search.list` | 100 calls, 1 unit | own bucket (unused here) |
| everything else | 10,000 units | shared |

Per-call costs (shared bucket): `captions.insert` **400**, `captions.update` 450, `captions.list` 50,
`thumbnails.set` 50, `videos.update` 50, `videos.delete` 50, `playlists.insert` 50, `playlistItems.insert` 50,
`channels.list`/`videos.list`/`playlists.list`/`playlistItems.list`/`videoCategories.list` 1.

A full publish with thumbnail + captions + one playlist = 1 upload-call + 500 shared units → ~19–20 such publishes
per day per project before the extension/audit (YouTube API Services - Audit and Quota Extension Form). Quota
extension requires passing the API compliance audit.

Also note (2026-11-02 change): uploads from unverified API projects are **no longer locked to private**.

## 5. Errors → connector kinds

Responses use `error.errors[0].reason`; a bare 403 is ambiguous, classify by reason:

- `quotaExceeded` → project quota exhausted (shared 10k or upload bucket); `rateLimitExceeded` → back off/retry;
  `uploadLimitExceeded` (note: **400**, not 403) → user's channel daily upload limit, not project quota;
  `userRequestsExceedRateLimit` / `uploadRateLimitExceeded` → rate.
- `401` (`authTokenExpired`/`invalidCredentials`) → refresh once, then `needs_reauth`.
- `invalid_grant` on refresh → `needs_reauth`. `insufficientPermissions` / `forbidden` → reauth or permissions.
- `youtubeSignupRequired` (401) → Google account has no channel.
- `invalidTitle` / `invalidDescription` / `invalidTags` / `invalidCategoryId` / `invalidPublishAt` /
  `invalidVideoMetadata` → bad request, name the field.
- Thumbnail `forbidden` → verify channel / no custom thumbnails permission (not a full connection break).
- `403 forbiddenPrivacySetting` → forced private/members-only; resend current privacyStatus; retry later.
- `404 session expired` on resumable upload → restart from byte 0. `409` conflicts → retry.
- `500/502/503/504` / `backendError` → transient retry.

## 6. What this changes in the connector design (confirmations)

- Auth kind for YouTube = `oauth-loopback` (PKCE, 127.0.0.1 random port, `access_type=offline` +
  `prompt=consent`); app credentials = optional client id + optional client secret; account credential =
  refresh token (long-lived) + in-memory access token (1 h) + token expiry.
- `publishVideo`, `updateMetadata`, `setThumbnail`, `addCaption`, `playlists.*`, `listTargets`,
  `validateConnection`, `getPublication`, `deletePublication` all fit the generic capability set; no
  YouTube-specific capability names needed.
- `publications` needs per-step status (upload / thumbnail / captions / playlists), resumable session URI +
  bytes sent, remote video id, processing status, privacy status returned (YouTube may override), failure kind.
- `updateMetadata` must read-then-write full `snippet`+`status` because omitted fields are wiped — a per-adapter
  detail, not generic.
- Resumable upload is the one transport that doesn't fit `remoteCall`'s retry-whole-request model; keep it a
  dedicated upload loop (as 34 designed) behind the shared transport/error types.
- Shorts: same `publishVideo`; thumbnail only after processing succeeds; captions skipped (burned in).

## Sources (fetched 2026-12-31)

- videos.insert: https://developers.google.com/youtube/data/reference/rest/v3/videos/insert
- videos.update: https://developers.google.com/youtube/data/reference/rest/v3/videos/update
- videos resource (status / processingDetails / limits): https://developers.google.com/youtube/data/reference/rest/v3/videos
- channels resource (longUploadsStatus, uploads playlist): https://developers.google.com/youtube/data/reference/rest/v3/channels
- captions.insert: https://developers.google.com/youtube/data/reference/rest/v3/captions/insert
- thumbnails.set: https://developers.google.com/youtube/data/reference/rest/v3/thumbnails/set
- playlistItems.insert: https://developers.google.com/youtube/data/reference/rest/v3/playlistItems/insert
- playlists.insert: https://developers.google.com/youtube/data/reference/rest/v3/playlists/insert
- errors: https://developers.google.com/youtube/data/reference/rest/v3/errors
- quota calculator: https://developers.google.com/youtube/data/determine_quota_cost
- OAuth desktop: https://developers.google.com/identity/protocols/oauth2/native-app
- OAuth loopback migration: https://developers.google.com/identity/protocols/oauth2/resources/loopback-migration
- OAuth refresh/expiry: https://developers.google.com/identity/protocols/oauth2 (refresh token expiration)
- OAuth app audience / verification: https://support.google.com/cloud/answer/15549945 ,
  https://developers.google.com/identity/protocols/oauth2/production-readiness/overview ,
  https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
