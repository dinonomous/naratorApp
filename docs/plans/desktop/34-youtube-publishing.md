# 34 — Publish to YouTube from the app (desktop-direct)

**Status:** planned 2026-11-15. Nothing built. Stage Y0 is yours (Google Cloud setup), the rest is code.

## What this adds

A creator connects their YouTube channel once, in Settings. After that, every finished video can be uploaded from where
it already lives:

- a chapter video,
- a range video (Videos tab),
- the full recap,
- a short (Shorts tab).

Each upload carries its title, description, tags, privacy or schedule, and the made-for-kids and altered-content answers.
The thumbnail, the English subtitles (the same cues as **Save SRT**) and playlist membership follow in the same run.
Uploads survive a lost connection and a quit: they resume where the bytes stopped.

**Option A only: the user's machine talks to Google directly.** No Narrator server sits in the path. The video bytes,
the OAuth tokens and the metadata never touch `apps/api`. The API is involved only through the existing telemetry
counters (§ Telemetry).

## Architecture

```mermaid
graph LR
  subgraph Desktop["User's machine: Narrator (Electron main)"]
    UI[renderer: Settings YouTube section,<br/>Publish dialog, upload rows] -- tRPC --> R1[features/youtube/router.ts<br/>connect, playlists, uploads]
    UI -- tRPC --> R2[pipeline/routers/publish.ts<br/>publish a chapter, range, recap or short]
    R2 --> P[pipeline/publish.ts<br/>source: file, thumbnail, SRT, defaults]
    P --> Q[features/youtube/queue.ts<br/>one upload at a time, persisted]
    R1 --> C[features/youtube/connection.ts<br/>sealed refresh token, access token in memory]
    Q --> U[features/youtube/resumable.ts<br/>chunked PUT, 308, resume]
    Q --> A[features/youtube/api.ts<br/>thumbnail, captions, playlists, videos]
    A --> RC[shared/remote remoteCall<br/>retry, timeout, Stop, typed errors]
    C --> O[features/youtube/oauth.ts<br/>PKCE + loopback 127.0.0.1]
    DB[(app.db: youtube_uploads,<br/>app_settings youtube.*)]
    Q --- DB
    C --- DB
  end
  O -- system browser --> G1[accounts.google.com<br/>consent screen]
  O -- code to tokens --> G2[oauth2.googleapis.com/token]
  U -- video bytes --> G3[www.googleapis.com/upload/youtube/v3]
  RC -- JSON, image, SRT --> G3
  Q -. counts only .-> T[apps/api /v1/events<br/>existing telemetry]
```

### The flows

**Connect (once per machine):**

1. The user clicks **Connect YouTube**. Main opens a one-shot server on `127.0.0.1:<random>` and opens the Google
   authorize URL in the system browser. The URL carries:
   - PKCE S256, `state`;
   - `access_type=offline` and `prompt=consent`, so a refresh token always comes back;
   - the single scope `youtube.force-ssl`.
2. Google's consent screen lets the user pick the channel (a Google account can own several Brand Account channels).
   The token is bound to that channel.
3. The browser lands on the loopback. The code and verifier are exchanged at `oauth2.googleapis.com/token`, and the
   browser is redirected to `narrator.dineshwar.me/desktop/youtube-connected`.
4. `channels.list?part=snippet,status&mine=true` names the channel. The refresh token is sealed with `safeStorage`; the
   channel's id, title and avatar go in `app_settings`.

**Upload (per video):**

1. **Publish** on a card → `publish.defaults({ kind, id })` fills the dialog (title, description with chapter
   timestamps, series defaults).
2. The user edits and confirms → `publish.start` writes a `youtube_uploads` row (`queued`) and returns.
3. `queue.ts` picks it up:
   - starts a resumable session (`POST /upload/youtube/v3/videos?uploadType=resumable`) and stores the session URI;
   - PUTs 8 MiB chunks, persisting `bytes_sent` after each;
   - on `201` stores the video id.
4. Post-steps, each with its own status so one failure doesn't redo the others: thumbnail → captions → playlists.
5. The row ends `done`, or `failed` with a typed reason and a Retry button.

**Resume:** on startup, every `uploading` row asks its session URI where it stopped (`PUT`, `Content-Range: bytes */N`):

- `308` + `Range` → continue from the next byte;
- `200`/`201` → the upload had finished before the quit; store the id;
- `404` → the session expired; start a new session from byte 0.

A session that 404s never created a video, so this cannot double-post.

## What you need (developer / app owner)

All in the Google Cloud console, under your own Google account. **No server, no secret on `apps/api`.**

| # | What | Notes |
|---|---|---|
| 1 | A Google Cloud project, e.g. `narrator-youtube` | Its quota is shared by **every** user (see Quota). Keep it separate from the Better Auth login client's project, so a YouTube verification review never touches sign-in |
| 2 | Enable **YouTube Data API v3** | APIs & Services → Library |
| 3 | OAuth consent screen: External, app name "Narrator", support email, logo, homepage `https://narrator.dineshwar.me`, privacy `…/privacy`, terms `…/terms`, authorized domain `dineshwar.me` | Scope: `https://www.googleapis.com/auth/youtube.force-ssl` |
| 4 | OAuth client, type **Desktop app** | Google allows any loopback port for this type. Its client id (and "secret") go into `features/youtube/youtube.config.ts` |
| 5 | **Beta: keep Publishing status = Testing** and add each beta tester's Google account under Test users | Google's console caps test users (100). Testing-mode refresh tokens **expire after 7 days** (Google OAuth docs), so testers reconnect weekly. The app says so instead of failing mysteriously |
| 6 | **Before an open release: submit for verification** | Google requires: a homepage on a verified domain (Search Console) that describes the app; the same privacy link on the homepage and the consent screen; a scope justification ("captions.insert and playlistItems.insert accept only `youtube.force-ssl` or `youtubepartner`"); an English **demo video** of the full flow, consent screen included |
| 7 | **Before scale: request a quota extension** (YouTube API Services form) | Comes with the YouTube API Services compliance audit: privacy policy, ToS links, data deletion on disconnect. This plan builds all of those |

**About the client secret:** a Desktop client is a *public* client. Google's installed-app guide says such apps
"cannot keep secrets confidential", and that `client_secret` is optional at token exchange and refresh. Stage Y1 proves
whether Google accepts the exchange without it:

- If it does, ship only the id.
- If it doesn't, embed the secret. It's not a credential (anyone can extract it from any desktop app); PKCE is what
  protects the exchange.

Either way the value lives in `youtube.config.ts`, not the root `.env`. Dev overrides it with `NARATOR_YT_CLIENT_ID` and
`NARATOR_YT_CLIENT_SECRET`.

## What the user needs

| What | Why | Where the app helps |
|---|---|---|
| A Google account **with a YouTube channel** | `channels.list mine` is empty otherwise | Connect fails with "This Google account has no channel yet" and a link to `youtube.com/create_channel` |
| **A phone-verified channel**, for videos over 15 minutes and custom thumbnails | Range videos and recaps are usually longer than 15 minutes | The dialog reads `channel.status.longUploadsStatus` before uploading. Not `allowed` + video > 15 min → a warning with a link to `youtube.com/verify` before any bytes move. A thumbnail 403 says the same |
| Beta: be on your test-user list | Testing mode | Connect fails with Google's "access blocked" page; the Settings note says to ask for an invite |
| Answer made-for-kids per upload | A COPPA requirement; YouTube refuses to guess | A required yes/no in the dialog, with the series default preselected |

## Quota (per Google project, shared by all users)

From `determine_quota_cost` (fetched 2026-11-15):

| Call | Cost | Used for |
|---|---|---|
| `videos.insert` | 1 unit, **in its own bucket of 100 calls/day** | the upload |
| `thumbnails.set` | 50 | thumbnail |
| `captions.insert` | **400** | subtitles |
| `playlistItems.insert` | 50 per playlist | playlists |
| `playlists.insert` | 50 | create playlist |
| `videos.update` | 50 | edit after upload |
| `channels.list`, `playlists.list`, `videos.list` | 1 | connect, picker, status |
| Default budget | 10,000 units/day + the 100-upload bucket | |

**What a full publish costs:** one upload, a thumbnail, subtitles and one playlist add come to about 500 units. That's
≈ **20 full publishes a day across all users**, and subtitles are 80% of it. Fine for the beta; an open release needs
the extension (step 7).

**What the app does about quota:**

- **It shows the cost before uploading.** The dialog footer reads e.g. "Uses ~500 of Narrator's shared daily YouTube
  quota". The subtitles checkbox says it is the expensive part.
- **It names the right limit when it runs out.** `403 quotaExceeded` is the shared limit: "YouTube's daily limit for
  Narrator is used up; it resets at midnight Pacific." The row keeps its place and its Retry button. `uploadLimitExceeded`
  is the user's own channel limit, and gets its own message.
- **You see real consumption** through telemetry: units per method, never content.

## Code layout

A new feature folder, `main/features/youtube/`, owns everything that talks to Google. It knows nothing about chapters,
ranges or shorts: it uploads *a file with metadata*. Turning a range into a file + thumbnail + SRT reads video, thumbnail,
shorts and subtitles. That is orchestration, so it goes in `pipeline/`, the same reason `rangeRender.ts` lives there.

```
main/features/youtube/
  youtube.config.ts   endpoints, scope, client id/secret (+ dev env override), chunk size (8 MiB = 32 x 256 KiB),
                      retry/backoff numbers, chunk timeout, status-poll interval. Every number in one reviewed file.
  meta.ts             IMPORT-FREE (renderer value-imports it; tools/checks runs it): limits and validators
                        - titleProblems: <= 100 chars, no < or >
                        - descriptionProblems: <= 5000 BYTES (TextEncoder), no < or >
                        - tagsProblems: <= 500 chars total; a tag with a space counts 2 for its quotes, commas count
                        - PRIVACY = private | unlisted | public, plus `publishAt` (only with private)
                        - CATEGORIES: the short list worth offering (24 Entertainment, 1 Film & Animation, 22 People & Blogs)
                        - UploadStatus / StepStatus types, YoutubeMetadata zod schema (shared by router and dialog)
  description.ts      pure: fills the series description template ({series}, {chapters}, {range}) and writes the
                        chapter timestamp block. YouTube's rules: the first stamp is 00:00, at least 3 stamps, each
                        segment >= 10 s; otherwise no block (a broken block shows nothing on YouTube anyway)
  oauth.ts            ELECTRON-FREE: Google authorize URL, code exchange, refresh, revoke
                        (`https://oauth2.googleapis.com/revoke`). The loopback server and PKCE come from
                        account/oauth.ts (see "Reuse" below)
  connection.ts       the electron half, mirroring account/session.ts:
                        - refresh token sealed in app_settings `youtube.refreshToken` (sealSecret/openSecret)
                        - access token in memory only, single-flight refresh 2 min before expiry
                        - `youtube.channel` JSON {id, title, avatarUrl, longUploads}
                        - states: disconnected | connecting | connected | expired (invalid_grant: Testing's 7 days,
                          revoked in Google settings, 6 months unused) | no_channel
                        - an EventEmitter feeding `youtube.events`
                        - disconnect = revoke at Google (best effort) + delete both settings + mark queued rows failed
  errors.ts           pure: a YouTube error body → RemoteErrorKind + the sentence the UI shows. Google puts the real
                        reason in `error.errors[0].reason`; a bare 403 is NOT always `auth`:
                          quotaExceeded → quota (shared, resets midnight PT)  · uploadLimitExceeded → quota (channel)
                          insufficientPermissions / forbidden → auth          · youtubeSignupRequired → no channel
                          invalidTitle / invalidDescription / invalidTags → bad_request (names the field)
                          thumbnail 403 → "verify your channel"               · 401 → refresh once, then expired
  api.ts              the Data API calls, each a few lines on remoteCall with bearer auth from connection.ts:
                        channelMine, playlistsMine (paged 50), createPlaylist, addToPlaylist, setThumbnail (image bytes,
                        uploadType=media), insertCaption (multipart), updateVideo (FULL snippet: update replaces it),
                        videoStatus (processingDetails + status), deleteVideo
  multipart.ts        pure: a multipart/related body (JSON part + file part) for captions.insert
  resumable.ts        ELECTRON-FREE, deps injected (fetch, readChunk, sleep, now): start session, PUT chunks with
                        Content-Range, read 308 Range, status query, resume, 404 → `expired`. Retries a dropped
                        connection and 500/502/503/504 with backoff, honouring Retry-After (reuses
                        shared/remote's retryAfterMs); any other 4xx is permanent. Reports progress per chunk
  thumbnail.ts        sharp: the stored PNG → 1280x720 JPEG q90 (YouTube's recommended size; also keeps it well under
                        any size limit)
  queue.ts            the upload worker:
                        - one upload at a time, app-wide (bandwidth is the bottleneck)
                        - reads the oldest `queued` row; holds an open file handle for the whole upload, so a
                          re-render that replaces the asset can't swap bytes mid-upload
                        - persists session URI + bytes_sent per chunk; runs the post-steps
                        - powerSaveBlocker('prevent-app-suspension') while uploading
                        - startup recovery (above); progress on the `youtube.uploads` event stream
                        - Stop = pause (abort the chunk, keep the session); Remove = forget the row
                        - `isUploading()` for main.ts
  router.ts           youtube.*  (zod on every input)
                        status · events (subscription) · connect · cancelConnect · disconnect
                        playlists.list · playlists.create
                        uploads.list({seriesSlug?}) · uploads.events (subscription: progress) · uploads.pause ·
                        uploads.resume · uploads.retryStep({id, step}) · uploads.remove · uploads.refreshStatus
                        uploads.update({id, metadata})  (videos.update + re-set thumbnail/captions on request)
                        uploads.deleteFromYoutube({id})  (videos.delete; the dialog confirms first)

main/pipeline/
  publish.ts          publishSource({kind, id}) → { videoPath, videoAssetId, durationSec, thumbnailAssetId | null,
                        captions: () => Promise<string | null> (SRT text, built lazily), defaults: YoutubeMetadata }
                        per kind:
                          chapter → chapters.videoAssetId, series thumbnail, chapterSubtitleCues
                          range   → chapterRanges.videoAssetId/thumbnailAssetId, rangeCues (below), chapter stamps
                          recap   → series.fullRecapAssetId, series thumbnail, cues joined per chapter
                          short   → shorts.videoAssetId; title from shorts.title, description from script.postCopy;
                                    no thumbnail (Google: a Short's thumbnail only after processing) and no captions
                                    (the captions are burned in)
                        refuses: no video yet, a render in progress (renderLock), a stale range intro (the same
                        check saveSrt makes)
  rangeSubtitles.ts   rangeCues(range): the body of today's chapterRanges.saveSrt, moved so saveSrt and publish
                        share it. Also returns each member chapter's start offset → the description's timestamps
  routers/publish.ts  publish.defaults({kind,id}) · publish.start({kind, id, metadata, options:{thumbnail, captions,
                        playlists[]}}) · publish.preflight({kind,id}) → {durationSec, needsLongUploads, quotaUnits,
                        alreadyUploaded: {videoId, stale}[]}

main/shared/db/
  schema.ts           + youtube_uploads table, + series.youtube_defaults (JSON)
  repository/youtubeUploads.ts   create / get / list by series / next queued / patch progress / patch step /
                        reclaimInterrupted (uploading → queued; the queue resumes it) / latestForSource

main/shared/remote/   (small, additive change; see "remoteCall changes")

renderer/components/youtube/
  useYoutube.ts       status + `youtube.events`, and the uploads list + `uploads.events`, as one hook
  YoutubeSection.tsx  Settings → YouTube: connect / connected channel (avatar, title, "long uploads: allowed"),
                        disconnect, the beta's 7-day note, what the permission allows and that nothing leaves the
                        machine except to Google
  PublishDialog.tsx   the form (below); opened from every card
  PlaylistPicker.tsx  existing playlists (multi-select) + "New playlist…" inline
  UploadRow.tsx       progress, status, per-step chips (thumbnail / subtitles / playlists), Retry, Pause, Open in Studio
  UploadsSection.tsx  series Videos tab: "On YouTube": every upload of this series, newest first, stale ones flagged
  SeriesDefaults.tsx  series Settings tab: default privacy, playlist, tags, category, description template, made for kids
```

**Touch points in existing files.** These are one-line additions unless stated:

- `main/trpc/router.ts`: `youtube`, `publish`.
- `main/main.ts`: start the queue after `initDatabase`, and `initUpdater({ isBusy: … || isUploading() })`. An update
  must not restart the app mid-upload; resume would cope, but it would be a needless surprise. `before-quit` pauses the
  queue (aborts the chunk), so the next launch resumes.
- `pipeline/routers/chapterRanges.ts`: `saveSrt` calls `rangeCues`.
- `renderer/pages/settings.tsx`: one `<Section title="YouTube">`.
- `RangeCard.tsx`, the full-recap card in `pages/library/series/videos.tsx`, the chapter video spot, and the shorts card:
  a **Publish** button plus an `UploadRow` when an upload exists.
- `ActiveRunsPanel.tsx`: active uploads are listed with runs.
- `apps/web/app/desktop/youtube-connected/page.tsx`: a copy of `signed-in` with its own sentence.
- `apps/web/app/privacy/page.tsx` + `terms/page.tsx`: the YouTube section (§ Compliance).

### Reuse, not copies

- **The loopback + PKCE half of `features/account/oauth.ts`.** Split `startLoopbackLogin` into a generic
  `loopbackAuthorize({ authorizeUrl: (redirectUri, challenge, state) => string, doneUrl, open, signal })` that returns
  `{ code, redirectUri, verifier }`. `startLoopbackLogin` becomes that call plus its own exchange; its behaviour and
  `pkce.check.ts` stay as they are. youtube imports it.
  - This is a **new known edge, youtube → account**, added to CLAUDE.md's list.
  - Two consumers is not yet `shared/`; a third OAuth integration moves it.
- **`sealSecret` / `openSecret`** for the token, and Settings' existing unencrypted-storage warning reads
  `youtube.refreshToken` too.
- **`chapterSubtitleCues`, `offsetCues`, `toSrt`** for captions: YouTube gets byte-for-byte the file Save SRT writes.
- **`createRenderLock`** state, to refuse publishing a range that is rendering.
- **`ui/progress.tsx`** (Radix, `role=progressbar`, `bg-brand`), and the existing `dialog`, `select`, `checkbox`,
  `segmented`, `textarea` and `input`. No new shadcn component is needed.

### remoteCall changes (shared/remote)

Today `remoteCall` assumes a Settings API key and a JSON POST. YouTube needs:

- a bearer token from `connection.ts`;
- `PUT`;
- raw bodies (image bytes, multipart).

The additions, all optional, so every existing caller is unchanged:

- `RemoteRequest.auth?: () => Promise<Record<string,string>>`: when set, `getKey` isn't called.
- `method?`, `rawBody?: BodyInit`, `headers?`, `baseUrl?` (the upload host differs from the API host).
- `RemoteProviderId` gains `'youtube'`, which is **not** a Settings `Provider`. `RemoteError.provider` widens to
  `RemoteProviderId`, and `PROVIDER_LABELS` lookup falls back to the provider's own `label`.
- `kindForStatus` stays generic. youtube's `errors.ts` refines the kind from the body (the 403 cases above) through a
  `classify?: (status, body) => {kind, message}` hook on the request.
- `usage` is omitted: YouTube calls aren't billed, so no Usage-ledger rows. Quota goes to telemetry instead.

**The resumable PUT loop is deliberately NOT on remoteCall.** remoteCall's retry re-sends a whole request, which for a
2 GB body means starting over, and it doesn't know `308`. `resumable.ts` is the one other HTTP loop in the app, for that
reason. It reuses `RemoteError`, `retryAfterMs` and the youtube classifier, so its failures read the same as
everyone else's.

## Data

```ts
// shared/db/schema.ts
export const youtubeUploads = sqliteTable('youtube_uploads', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  seriesSlug: text('series_slug').notNull().references(() => series.slug),
  sourceKind: text('source_kind', { enum: ['chapter', 'range', 'recap', 'short'] }).notNull(),
  sourceId: text('source_id').notNull(),          // chapter/range/short id, or the series slug for the recap
  channelId: text('channel_id').notNull(),        // which channel it went to; a reconnect to another channel is visible
  // The asset that was uploaded. Deliberately NOT a foreign key, like narration_results.source_narration_id: an upload
  // must not keep an old render alive (assetUsage + the sweep stay unchanged), and differing from the source's
  // current videoAssetId is how "re-rendered since upload" is shown.
  videoAssetId: text('video_asset_id').notNull(),
  thumbnailAssetId: text('thumbnail_asset_id'),   // same rule
  metadata: text('metadata').notNull(),           // YoutubeMetadata JSON as sent (title, description, tags, category,
                                                  //   privacy, publishAt, madeForKids, synthetic, language, playlists)
  options: text('options').notNull(),             // {thumbnail, captions, playlists[]} as chosen
  status: text('status', { enum: ['queued', 'uploading', 'paused', 'finishing', 'done', 'failed'] }).notNull().default('queued'),
  steps: text('steps').notNull().default('{}'),   // {thumbnail|captions|playlists: 'pending'|'done'|'failed'|'skipped'}
  sessionUri: text('session_uri'),                // the resumable session; null before start / after done
  bytesSent: integer('bytes_sent').notNull().default(0),
  bytesTotal: integer('bytes_total').notNull(),
  videoId: text('video_id'),                      // YouTube's id once created
  processing: text('processing'),                 // last videos.list processingDetails.processingStatus
  error: text('error'),                           // the sentence the UI shows; errorKind beside it
  errorKind: text('error_kind'),
  ...timestamps,
  updatedAt: text('updated_at').notNull().default(sql`(current_timestamp)`),
}, (t) => [index('youtube_uploads_series_idx').on(t.seriesSlug), index('youtube_uploads_source_idx').on(t.sourceKind, t.sourceId)])

// series: + youtubeDefaults: text('youtube_defaults')   // JSON; null = app defaults (meta.ts DEFAULTS)
```

- The connection is two `app_settings` rows: `youtube.refreshToken` (a sealed `StoredSecret`) and `youtube.channel`.
  One connected channel at a time (Decision 1).
- `pnpm db:generate` makes the migration. No hand edits.
- `reclaimInterrupted` joins the other startup reclaims in `main.ts`.

## The Publish dialog

The fields, in this order:

1. **Title.** Default for a range: `{series}: {range label}`, e.g. "Raising Villains: Chapters 1-10". It has a live
   100-character counter.
2. **Description.**
   - The series template, filled in; the default template is `{series} recap, chapters {first}–{last}.\n\n{chapters}`.
     `{chapters}` is the timestamp block, e.g. `00:00 Chapter 1`.
   - The counter shows **bytes** (out of 5000), since that is YouTube's limit and Korean or emoji text counts more than
     once.
3. **Tags,** as chips, with the 500-character rule applied the way YouTube counts it.
4. **Visibility,** a `segmented` control: Private / Unlisted / Public / Scheduled.
   - Scheduled reveals an `<input type="datetime-local">`, sent as private + `publishAt`.
   - The default is **Private** (Decision 3).
5. **Playlists** (`PlaylistPicker`).
6. **Category** (`select`).
7. **Audience,** required: "Made for kids?" Yes / No, with nothing preselected unless the series default says so.
8. **Altered or synthetic content,** a checkbox with YouTube's own wording and a "what counts" link (Decision 4).
9. **Thumbnail,** checked when one exists, with a preview.
   **Subtitles,** checked, labelled "(~400 quota units)".
10. **Footer:** the quota estimate, and the preflight warnings (long-upload eligibility, already uploaded).
    - An "already uploaded" warning offers **Upload again** or **Update that video**.
    - Update runs `videos.update` plus a re-set thumbnail and captions. The API can't replace a video's file, so a
      re-render always means a new upload, and the dialog says so.

**Validation.** It is the same zod schema in the dialog and the router (`meta.ts`). Following `validate-input-after-interaction`, a
field's error shows only after the user has left it once. Submit validates everything.

**Progress.** It is shown with `ui/progress.tsx` and a `role="status"` line ("Uploading 41%", then "Uploaded", "Adding
subtitles…"). The finish is announced politely and focus is never moved.

## Errors the user can act on

| What happened | Status | Message / action |
|---|---|---|
| Refresh token rejected (Testing's 7 days, revoked, 6 months unused) | connection `expired`, queued rows wait | "Reconnect YouTube": one click reruns Connect; waiting uploads continue |
| Network down mid-upload | `paused` after the retries | Resumes by itself when a retry succeeds; **Resume** button |
| Session expired (404) | restarts from byte 0 | logged; no user action |
| `quotaExceeded` | `failed` (quota) | "Narrator's shared daily YouTube limit is used up; resets midnight Pacific." Retry |
| `uploadLimitExceeded` | `failed` (quota) | "Your channel hit YouTube's daily upload limit." |
| Video > 15 min, channel not verified | refused at preflight | link to `youtube.com/verify` |
| Thumbnail 403 | step `failed`, upload `done` | "Verify your channel to set custom thumbnails", with **Retry thumbnail** |
| Source file gone when resuming | `failed` | "This video was re-rendered or deleted. Publish the new one." |
| Title/description/tags invalid (server says so) | `failed` (bad_request) | field named; **Edit and retry** reopens the dialog with the row's metadata |

## Telemetry

Counts and kinds only, on the existing allowlist (`telemetryEvents.ts`). No title, description, channel or video id.

- `youtube_upload` `{ kind, outcome, errorKind?, sizeBucket, durationBucket, steps }`
- `youtube_quota` `{ method, units }`, batched per day

This is how you see the shared quota draining before Google tells you. `/v1/events` already accepts arbitrary names,
so the API needs no change. An admin chart is out of scope.

## Compliance (YouTube API Services Terms; part of the verification and the audit)

- **Privacy policy** (`apps/web/app/privacy`), a new section:
  - what is accessed (channel name and id, playlists; uploads the user starts);
  - that tokens and data are stored **only on the user's device**, and nothing is sent to Narrator's servers except
    anonymous counts;
  - a link to the **Google Privacy Policy**;
  - how to revoke: Disconnect in the app, or `myaccount.google.com/permissions`.
- **Terms** (`apps/web/app/terms`): using the YouTube feature means agreeing to the **YouTube Terms of Service**
  (linked).
- **Disconnect deletes the stored token and channel row and revokes at Google.** The upload history rows stay; they're
  the user's own records. An optional "Forget upload history" button clears them.
- **The Connect button follows Google's branding guidelines.** A YouTube logo, used per the brand rules, sits only on
  the connect button and in Settings.

## Stages

Desktop stages run one at a time (README rules). Each is `stage-implementer`-sized; the orchestrator verifies before the
next starts.

| # | Scope | Check |
|---|---|---|
| **Y0 (you)** | Google Cloud steps 1–5 above; paste the Desktop client id into the brief | Connect page loads for a test user |
| Y1 | Connect and disconnect: the `loopbackAuthorize` split in `account/oauth.ts`; `youtube/oauth.ts`, `connection.ts`, `youtube.config.ts`; `youtube.status/events/connect/cancelConnect/disconnect`; Settings section; web `youtube-connected` page | `pkce.check` unchanged and green; new `youtubeOAuth.check.ts` with stub fetch (authorize URL params, exchange without secret, single-flight refresh, `invalid_grant` → `expired`); **live: you connect your own channel** (free) and disconnect; the token is revoked in Google's permissions page |
| Y2 | remoteCall additions; `api.ts`, `errors.ts`, `multipart.ts`; `youtube.playlists.*` | `remoteCall.check` gains: custom auth skips `getKey`, PUT + raw body, classify hook; `youtubeErrors.check.ts` maps every row of the errors table from real Google error bodies; `multipart.check.ts`; live: list your playlists (1 unit) |
| Y3 | Schema + repository; `resumable.ts`, `thumbnail.ts`, `queue.ts`; startup reclaim; `isUploading` in updater + quit pause; powerSaveBlocker | `resumable.check.ts` against a stub server: chunks are 256 KiB multiples; 308 resume from `Range`; a dropped chunk is retried; status query after "crash"; 404 → new session; 201 during status query → done. `db.check` covers the repo. **Live: upload one chapter video as Private** (1 upload unit), kill the app at ~30%, relaunch, it resumes; delete it in Studio after |
| Y4 | Post-steps: thumbnail, captions, playlists; `rangeSubtitles.ts` refactor | `saveSrt` writes byte-identical files before and after the refactor on two dev ranges (**fail-before not needed; equality is the check**); live on the Y3 test video: thumbnail set, English track present in Studio, video in a test playlist (≈500 units) |
| Y5 | `pipeline/publish.ts` + `routers/publish.ts`; `meta.ts`, `description.ts`; `series.youtube_defaults` | `youtubeMeta.check.ts`: byte-counted description, tag counting (`Foo Baz` = 9), `<`/`>` refused, publishAt only with private; `description.check.ts`: timestamps 00:00 first, ≥ 3, ≥ 10 s, else no block; preflight refuses a rendering range and a stale intro |
| Y6 | Renderer: `PublishDialog`, `UploadRow`, `UploadsSection`, `SeriesDefaults`, entry points on all four cards, `ActiveRunsPanel` | CDP: open the dialog on a range, validation after blur, queue a Private upload, progress updates live, pause/resume; dark + light screenshots; `pnpm lint` (hooks rules) |
| Y7 | After upload: `uploads.update` (full-snippet update), re-set thumbnail/captions, `deleteFromYoutube` behind an alert-dialog, processing status poll (every 30 s while a row is `done` + processing, up to 30 min) | live on the test video: edit the title, then delete it from the app |
| Y8 | Docs: `docs/desktop/youtube.md`; CLAUDE.md layout entry + the youtube → account edge; privacy + terms pages; the verification demo-video script | `pnpm -C apps/web typecheck && lint`; docs reviewed |

**Paid / quota calls.** None of this bills money. Y1–Y4 and Y7 spend a little of your project's free quota on your own
channel, and each live step waits for your go, like every live call in this repo. Nothing uploads Public during testing.

## Decisions needed

1. **One connected channel per machine** (recommended). Switching channels = disconnect + connect. Multi-channel means a
   channel picker on every upload and a token per channel; add it when a creator asks.
2. **Scope `youtube.force-ssl` only** (recommended). It is the narrowest single scope that covers captions and
   playlists, and it also covers upload and thumbnails. The alternative is `youtube.upload` alone (upload + thumbnail,
   no captions, no playlists). That's a gentler consent screen, but it loses two of the four asked features.
3. **Default visibility Private** (recommended). The creator checks it in Studio or schedules it. Public is one click
   away, never the default.
4. **Altered-content checkbox off by default, the user's call per series.** YouTube asks for disclosure of *realistic*
   synthetic content. An AI narrator voice over drawn panels is arguably not that, but it's your channel policy, not
   the app's.
5. **Subtitles checked by default** despite being 80% of the quota (recommended while quota is plentiful). Flip the
   default if telemetry shows the budget running out.
6. **No model-written titles or descriptions in this plan.** The template + timestamps are free. A "Write title"
   button on the narrator's summaries is a later, paid add-on.

## Out of scope

- Option B (tokens held by `apps/api`). Revisit only if you want per-user quota metering or a server-side kill switch.
- Comments, analytics, community posts, monetisation settings.
- Replacing a published video's file (the API can't).
- Uploading through the MCP agent tools. A `publish` tool is a small follow-up once Y5's procedures exist.
- Content ID / copyright claims on recap content. That's YouTube's process after upload; the app can't predict it.
