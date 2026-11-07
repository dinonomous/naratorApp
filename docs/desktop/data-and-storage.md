# Data and storage

The persistence layer: SQLite via better-sqlite3 and Drizzle (schema, repositories, migrations) and the on-disk asset storage under the storage root.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/shared/db/schema.ts` | Drizzle table definitions; the single source of truth for the schema |
| `apps/desktop/main/shared/db/index.ts` | `initDatabase()`: opens `userData/app.db`, WAL, runs migrations. Electron-bound |
| `apps/desktop/main/shared/db/connection.ts` | `getDb`/`setDb` only; imports types only, so repositories stay electron-free |
| `apps/desktop/main/shared/db/repository/*.ts` | One module per table (or table group); the only place queries are written |
| `apps/desktop/drizzle/` | Generated SQL migrations (`0000`-`0045`) plus `meta/`. Committed, never hand-edited |
| `apps/desktop/drizzle.config.ts` | drizzle-kit config, schema path points at `main/shared/db/schema.ts` |
| `apps/desktop/main/shared/storage/paths.ts` | Storage-root layout, id sharding, `relPathFor`/`absFromRel` |
| `apps/desktop/main/shared/storage/index.ts` | `importFile`, `getAsset`, `listAssets`, `resolvePath`, `deleteAsset`, `tmpFile`, `cleanupTmp` |
| `apps/desktop/main/shared/storage/lifecycle.ts` | `initStorage`, `sweepOrphanedAssets`, `replaceAsset`, `detachAsset` |
| `apps/desktop/main/shared/storage/cache.ts`, `cachePolicy.ts` | The derived cache: `noteCacheFile`, `reconcileDerivedCache`, `clearDerivedCache`, `cacheSummary`; the pure eviction rule |
| `apps/desktop/main/shared/media/chapterImageSource.ts`, `chapterImagePrepare.ts`, `chapterImageImport.ts` | Open a chapter's source; normalize imports into strips; publish them atomically with the dependent-work reset |
| `apps/desktop/main/shared/db/repository/assetUsage.ts` | Derives "who points at this asset" for the Assets page |
| `apps/desktop/main/shared/media/chapterImage.ts` | Electron-free bounded region reader for strips and legacy single images |
| `apps/desktop/main/shared/media/panelImage.ts` | Panel crops and preview bands through the region reader (live and cached) |
| `apps/desktop/tools/checks/db.check.ts` | Runs the real repositories against an in-memory DB with real migrations |

## Database

- File: `app.getPath('userData')/app.db` (dev: `<userData> (development)/app.db`). WAL journal mode. It survives updates and lives outside the app bundle.
- Drizzle over better-sqlite3 is **synchronous**; handlers return query results directly.
- better-sqlite3 is an N-API prebuild, so the same copy loads in Electron and in plain Node (verified 2026-09-30). There is no rebuild step. `drizzle-kit studio`/`push` can therefore load the driver, though neither has been tried against the app DB; migrations still go through `db:generate` plus the runtime `migrate()`.
- All `created_at`/`updated_at` columns are SQLite `current_timestamp` text (UTC).

### Tables

`schema.ts` defines these tables. There is no `characters` table any more (the header comment in the file is a leftover; `cast_members` replaced it).

**Files**

| Table | Role |
|---|---|
| `assets` | Every stored file: `kind` (image/audio/video/file), `origin` (import/generated), `mime`, `size`, `rel_path`, `original_name`. `hash` is reserved and unused |

**Catalog**

| Table | Role |
|---|---|
| `series` | One row per series (PK `slug`): title, cover `thumbnail_asset_id`, source (`source_id`, `source_external_id`) for re-syncing chapters, `end_credits_asset_id`, tone/narrator settings, `thumbnail_prompt`, `remove_text` (`off` / `empty`: video text removal), `voice_profile` (JSON, null = the app default). `thumbnail_fingerprint` is dead but kept: dropping a SQLite column costs a table rebuild |
| `chapters` | `(series_slug, chapter_number)` unique; denormalized `status`, `panel_count`, `video_asset_id`, `video_watermark` (the watermark key burned into that video; null = rendered before watermarks), `source_url`; legacy `raw_image_asset_id` or segmented `raw_image_width`, `raw_image_height`, immutable `raw_image_revision` |
| `chapter_image_strips` | Ordered managed PNG assets, common width, actual encoded height and chapter-relative `offset_y`; unique `(chapter_id, strip_index)` |
| `scenes` | One default scene per chapter today (real scene segmentation is not built). Panels FK to it |
| `panels` | Metadata only: `bbox_*` in raw-image pixels, `trim_bbox` (JSON `[x1,y1,x2,y2]` in the panel crop's space, the hand-set video-framing rect), `auto_trim_bbox` (castId's auto frame, same space; null = not computed, full panel = `[0,0,w,h]`; consumers use hand trim ?? auto), `bubbles_model` (null = bubbles not detected), `text_only` (castId's "only lettering" verdict; null = not decided), `keep_text` (opt this panel out of the series' text removal), `video_effect`. No stored crop |
| `panel_bubbles` | Speech-bubble and `text_free` boxes per panel from facebubble, panel-crop pixels, `conf`, `model`. Cascades with the panel; cleared by `panels.updateBbox` |
| `speaker_labels` | Hand-made training data (dev builds only): who speaks each bubble, with its own bubble and face boxes rather than ids, so labels outlive re-detection. Cascades with the panel; cleared by `panels.updateBbox` |
| `chapter_ranges` | A user-picked ordered group of chapters (`chapter_ids_json`) rendered as one recap video; own label, outro text, thumbnail, status; the intro (`intro_enabled`, `intro_style`, `intro_ask`, `intro_prompt`, `intro_script` JSON, `intro_asset_id` + `intro_key` cache, `intro_cues`) and `video_intro_key` (the intro the video carries) |

**Pipeline outputs** (one versioned table per stage, so regenerating one never touches another)

| Table | Role |
|---|---|
| `vision_results` | Per-panel vision facts: scene, continuity, environment, dialogue, `is_meaningful`, `extraction_failed`, `skip_reason`, `model` |
| `narration_results` | Per-panel narration, one row per panel per language (reads take a required `language`; `source_narration_id` is not an FK on purpose): rendered `text`, `template` (the words with name tags; null = none, or hand-edited), emotion, intensity, hook open/resolved. Voice params are written null now; tts derives pacing |
| `chapter_tags` | A chapter's name tags: `tag` (`#3`, `n1`), `description`, `face_group_id` (plain integer), `status` (`open/named/nameless/question`), `name`, `candidates`, `evidence`, `resolved_by`. Rewritten by every narration run |
| `audio_results` | Metadata only for panel audio: voice, speed, `applied_pause`, `duration_seconds` (these drive clip timing), `word_timings` + `aligner` (subtitle word times; null = not aligned). The wav is scratch, not stored |
| `chapter_summaries` | Versioned typed summaries (`type` e.g. `narration`, `story`) per chapter |
| `character_notes` | Who each cast member is to the story, one row per chapter in which it changed; read as of chapter N (plan 31). Story memory's other rows are `chapter_summaries` types `story`, `line`, `threads`. (`story_state`, the old series-wide blob, was dropped in migration 0005.) |
| `artifacts` | Polymorphic named outputs (`chapter_video`, `full_recap`, `thumbnail`) by `entity_type`/`entity_id` string; no FK on `entity_id`, enforced by the `record*` functions in `repository/artifacts.ts` |
| `jobs` | Append-only execution log; latest row per `(entity, type)` is a stage's status. `type` enum: `scrape chunk castId vision narration castEnroll castResolve tts music clean video thumbnail panel_narration_refresh`. `depends_on` reserved/unused |

**Cast**

| Table | Role |
|---|---|
| `cast_members` | A character per series: name, JSON `aliases`, description, first-seen, cached face `centroid` + `centroid_mean` (Float32 blobs), `embedding_model`. The centroid is a cache; the truth is the per-reference vectors |
| `cast_member_refs` | One reference face image per row: `asset_id`, `embedding` blob, `label`, `chapter_number` |
| `face_groups` | A chapter's unnamed faces clustered into one person: status `unresolved/named/ignored`, `cast_member_id`, `resolved_by`, `sim_threshold` and `embedding_model` as provenance |
| `panel_faces` | Detector output per panel, in the panel crop's pixel space: box, `name`, `best` guess, `gap`, cached `embedding`, `group_id`. Deleted when a panel bbox is edited |

**Audio editing and music**

| Table | Role |
|---|---|
| `audio_layers` | A sound on a chapter timeline in absolute seconds: gain, track, clip/offset/loop/fade, and `music_emotion` (set only on rows the scorer placed) |
| `music_tracks` | Which imported audio asset scores which emotion (many-to-many; unique on `(asset_id, emotion)`) |
| `music_analysis` | Per-asset ffmpeg measurement (LUFS, peaks, lead-in/tail, `energy`, `analyzer_version`). Derived, see below |

**App state**

| Table | Role |
|---|---|
| `app_settings` | Key/value JSON: `model.<slot>`, `apiKey.<provider>`, `tts.voiceProfile` (the app's default voice), `video.watermark`, `account.refreshToken`, `account.deviceId`, `telemetry.*` ([LLM and settings](llm-and-settings.md), [Account](account-and-telemetry.md)) |
| `llm_calls` | Ledger, one row per model call, **no FKs** so deleting a chapter never erases its cost. Read by the Usage page and the telemetry watermark |
| `analytics_outbox` | Queued telemetry events (UUID PK); capped at 10,000 newest rows |
| `cache_entries` | One row per file under `storage/cache/` (`rel_path` PK, `kind`, `size`, last access), so eviction does not depend on filesystem atime. Not an asset table |

### Repositories

`main/shared/db/repository/` holds one module per table (`series.ts`, `chapters.ts`, `panels.ts`, `visionResults.ts`, `jobs.ts`, `llmCalls.ts`, ...), plus cross-table read models (`assetUsage.ts`).

Rules:

- **Import `getDb` from `./connection`, never `./index`.** `index.ts` imports `electron` and calls `app.getPath()` at module load. `connection.ts` imports only types, which is what lets `db.check.ts` point the real repositories at an in-memory database under plain node.
- Query logic belongs in a repository. A feature that loads rows and joins/dedupes them in JS is a query not yet written (narration once did 1+N round trips per chapter before `listLatestVisionResultsByChapter` became one statement).
- "Latest version per panel" reads (`listLatest*ByChapter`) use correlated `MAX(id)` subqueries; `db.check.ts` pins them.
- `jobs.reclaimOrphanedRunningJobs()` marks leftover `running` rows `failed` ("Interrupted") on startup. A non-`done` latest status already means "needs to run" for resume logic.

### Migrations

1. Edit `main/shared/db/schema.ts`.
2. `pnpm db:generate` writes a numbered SQL file into `apps/desktop/drizzle/`. **Never hand-edit those files** (a `PreToolUse` hook blocks it).
3. At startup `initDatabase()` calls Drizzle's `migrate()`. The folder is `process.resourcesPath/drizzle` when packaged (shipped through electron-builder `extraResources`) and `app.getAppPath()/drizzle` in dev.

**The FK-off rebuild trap.** Dropping or altering a SQLite column makes Drizzle emit a create-copy-drop-rename table rebuild, prefixed with `PRAGMA foreign_keys=OFF`. That pragma is a documented no-op inside a transaction, and Drizzle runs each migration in `BEGIN/COMMIT`. With FKs enforced, the rebuild's `DROP TABLE panels` fails on child rows in `vision_results`/`narration_results`/`audio_results` and rolls back the whole startup. `initDatabase()` therefore sets `foreign_keys = OFF` **before** `migrate()` and back `ON` after. Keep that ordering. This is also why dead columns (`series.thumbnail_fingerprint`) are left in place.

## Storage

Bytes live on disk; the DB stores only metadata plus a path relative to the storage root, so the library stays portable.

```
<storageRoot>/                     default: userData/storage (override persisted in electron-store "settings")
  media/<kind>/<id[0:2]>/<id[2:4]>/<id><ext>     originals; persist and back up
  cache/{thumbs,panels,preview-bands,chapter-bands,clean}/...  derived, regenerable
  tmp/                                           scratch; wiped on every startup
```

`getStorageRoot()` reads `storageRoot` from electron-store, so it can be relocated later without breaking references (paths are relative). `setStorageRoot` exists but nothing in the UI relocates existing files. Ids are UUIDs and sharded two levels deep to avoid huge flat directories.

- **Import** (`storage.importFile(path, origin='import')`): copies to `<abs>.part` then `rename` (atomic; a crash never leaves a half-written file that looks complete), then inserts the `assets` row. The renderer only ever passes a *path*.
- **`assets.origin` decides who may delete a file.** `generated` = pipeline output owned by whichever row references it; once nothing does, the startup sweep reclaims it. `import` = a file the user chose; it survives having no references (that is what makes the Assets page a library, not a list of leftovers). `importFile` defaults to `import` because a wrong `import` merely lingers, while a wrong `generated` is deleted. `replaceAsset()` defaults to `generated` because its callers are renders; the two callers passing user-picked files (series thumbnail, end-credits loop) pass `import`.
- **`replaceAsset(old, src, onImported, origin)`**: import new, let the caller repoint the FK, *then* delete the old, in that order, so an FK never points at a deleted asset. Every code path that regenerates a result should use it rather than overwrite a pointer.
- **`detachAsset(id)`**: deletes the bytes only when `origin === 'generated'`; the caller clears its own FK.
- **`deleteAsset(id)`**: clears `music_analysis` first (it holds an FK), deletes the row, then the file.
- **`files.remove`** (tRPC) refuses with `CONFLICT` while `listAssetUsage()` shows a reference, unless `force`.

### Orphan sweep

`initStorage()` (startup): `ensureDirs()`, `cleanupTmp()`, then `sweepOrphanedAssets()` (a failure is logged and non-fatal). The sweep collects every asset id referenced by the owning columns:

`artifacts.asset_id`, `cast_member_refs.asset_id`, `series.thumbnail_asset_id`, `series.end_credits_asset_id`, `chapters.video_asset_id`, `chapters.raw_image_asset_id`, `chapter_image_strips.asset_id`, `chapter_ranges.video_asset_id`, `chapter_ranges.thumbnail_asset_id`, `chapter_ranges.intro_asset_id`, `audio_layers.asset_id`, `music_tracks.asset_id`, and the watermark image named in the `video.watermark` setting (a JSON row, not an FK column).

Then it deletes unreferenced assets **only if `origin = 'generated'`**; unreferenced imports are counted as `keptImports`. It is a safety net, not the primary cleanup mechanism.

**Two lists must stay in sync**: `sweepOrphanedAssets()` and `repository/assetUsage.ts` read the same columns on purpose, so "the manager says unused" and "the sweep says garbage" can never disagree. Adding a new asset FK means adding it to *both*; `db.check.ts` pins this. Forgetting the sweep list means those files are deleted at next startup (this is why the `audio_layers` and `music_tracks` entries carry warning comments).

`assetUsage` is derived, never stored: there is deliberately no `assets.chapterId`, because a second copy of ownership would drift.

`music_analysis` is a *measurement*, not a reference: it is deliberately absent from both lists (an untagged track would otherwise read as "in use" forever).

### Derived, not stored

Only inputs and final outputs are assets (raw chapter images, chapter/recap videos, thumbnails, character refs, imported audio). Intermediates are recomputed:

- **Panel images.** `panels.bbox*` plus the logical chapter source *are* the panel. `shared/media/panelImage.ts` retains PNG buffer/scratch, raw RGB and cached JPEG interfaces. Crops crossing storage boundaries reconstruct only intersecting rows. Gallery filenames include source revision, panel id, bbox and optional trim; cleaning and browser URLs also include the revision. `openChapter()` opens metadata only and its panel crops are asynchronous. Derived disk caches are regenerable and capped (see Derived cache below).
- **Chapter previews.** The editor loads visible bands plus a viewport buffer, up to 600 px wide, with global-coordinate overlays on a logical container. Face popups use token-protected `/region/<chapterId>` PNG requests. `rawImageUrl` is legacy-only; use `hasRawImage` for readiness. Preview queries return logical dimensions and ordered band URLs, never a fabricated giant-image URL.
- **Chapter source storage.** New imports proportionally normalize to `min(800, widest source)` and persist ordered lossless PNG strips no taller than 8,000 px. No artwork is cropped away and no whole chapter is stitched. `chapterImage.ts` clamps a requested rectangle before enforcing its 64 MiB RGB-result limit, bounds its process-wide decoded cache to the same size, and permits two concurrent assemblies; this is not a total native/model/application memory cap. Legacy sources keep their pixels and coordinates and lazily generate bounded cache bands. An explicit replacement clears geometry-dependent outputs and derived series story memory, whose compressed summary and hooks cannot safely be attributed to individual chapters. See the consumer and coordinate contract (plan "chapter-image-regions", in git history).
- **Panel audio.** `audio_results` holds only metadata. The wav sits in `storage/tmp` as `panel-<panelId>.wav` (`panelAudioPath`), and `ensurePanelAudio()` re-synthesizes from `narration_results` whenever it is missing. Because `tmp/` is wiped on startup, the video stage after a restart re-runs TTS for that chapter first.
- **Panel face boxes/embeddings** in `panel_faces` are a cache of a pure function of the panel crop; the `panels.updateBbox` handler (`features/library/routers/panels.ts`) deletes them.

### Derived cache

Everything under `storage/cache/` (panel crop JPEGs, preview bands, legacy chapter bands, cleaned frames, asset thumbnails) is regenerable. Each file is booked in `cache_entries` when written or served (`noteCacheFile`). `reconcileDerivedCache` runs at startup, a few seconds after a new cache write, and after a chapter render: it books files it finds untracked, drops rows whose file is gone, then evicts anything idle for `DERIVED_CACHE_MAX_IDLE_DAYS` (30) and, oldest access first, whatever keeps the total over `DERIVED_CACHE_MAX_BYTES` (1 GB). Settings → Storage shows the size and can clear it, refused while a run is active (`system.clearDerivedCache`).

## Gotchas

- Do not edit anything under `apps/desktop/drizzle/`; change the schema and regenerate.
- A new table that references an asset needs the sweep and `assetUsage` updated, plus a deletion path in `deleteAsset` if it holds an FK to it.
- `assets.id` is a uuid and the media-server key (the schema comment calling it the "media:// key" is stale; there is no such protocol).
- Chapter deletion cascades are manual in repositories/`chapterMaintenance.ts`; FKs here have no `ON DELETE CASCADE`, and FK enforcement is on outside migrations.
- `storage/tmp` is scratch: never keep anything there that must survive a restart.
