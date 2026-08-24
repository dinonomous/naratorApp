import { sql } from 'drizzle-orm'
import { blob, index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

/**
 * Drizzle table definitions. This is the single source of truth for the schema.
 * After editing, run `pnpm db:generate` to create a SQL migration in `drizzle/`.
 *
 * Ported from TheNarrator's `app/catalog/db.py`, with one deliberate structural
 * change: Python's `Panel` mixes panel metadata with vision/narration/TTS
 * output in one row. Here `panels` holds only metadata, and each pipeline stage
 * owns a separate, versioned result table (`vision_results`,
 * `narration_results`, `audio_results`) — regenerating one stage's output never
 * touches another's row. See the migration plan for the full rationale.
 */

const timestamps = {
  createdAt: text('created_at')
    .notNull()
    .default(sql`(current_timestamp)`),
}

/**
 * Stored files (images / audio / video / other). Bytes live on disk under the
 * storage root; this table holds only metadata + a path relative to that root,
 * so the library stays portable and large media never bloats the database.
 *
 * Every binary output in this schema — panel crops, audio, video, thumbnails —
 * is an `assets` row referenced by FK, never a bare path string. That's what
 * lets `storage/lifecycle.ts` guarantee a replaced/deleted result's file is
 * actually removed, not just orphaned (see that module's docs).
 */
export const assets = sqliteTable('assets', {
  id: text('id').primaryKey(), // uuid; also the media:// key
  kind: text('kind', { enum: ['image', 'audio', 'video', 'file'] }).notNull(),
  mime: text('mime').notNull(),
  size: integer('size').notNull(),
  relPath: text('rel_path').notNull(),
  originalName: text('original_name'),
  hash: text('hash'), // reserved for future integrity / dedup
  ...timestamps,
})

export type Asset = typeof assets.$inferSelect
export type NewAsset = typeof assets.$inferInsert

// --- Catalog: series / chapters / scenes / panels ---------------------------

export const series = sqliteTable('series', {
  slug: text('slug').primaryKey(),
  title: text('title').notNull().default(''),
  thumbnailAssetId: text('thumbnail_asset_id').references(() => assets.id),
  // sha256 of the exact inputs the current thumbnail was generated from (see
  // main/features/thumbnail/prompts.ts::contentFingerprint) — lets a regenerate
  // request skip the Gemini + Pollinations calls entirely when nothing that
  // would change the output has changed, mirroring Python's
  // `content_fingerprint`/meta-JSON skip-cache (runner.py).
  thumbnailFingerprint: text('thumbnail_fingerprint'),
  // Where this series came from, if it was created via the Browse flow (main/features/sources) —
  // null for manually-created or hand-migrated series. Lets `series.syncChapters` re-fetch
  // the source's current chapter list and register anything not seen locally yet, without
  // the user having to re-search/re-browse. `sourceExternalId` is the source's own opaque id
  // (e.g. webtoons' titleNo, MangaDex's UUID) — see main/features/sources/types.ts's `externalId`.
  sourceId: text('source_id'),
  sourceExternalId: text('source_external_id'),
  // User-uploaded loop video (memes, b-roll, ...) used as the visual background
  // for every chapter range's end-credits segment — see chapterRanges.outroText
  // and main/features/video/videoRender.ts::renderEndCredits. One per series, not per
  // range: it's a reusable channel asset, the outro line is what's per-range.
  endCreditsAssetId: text('end_credits_asset_id').references(() => assets.id),
  genre: text('genre').notNull().default(''),
  defaultTone: text('default_tone').notNull().default(''),
  userHints: text('user_hints').notNull().default(''),
  narratorMode: text('narrator_mode').notNull().default(''),
  narrationPerson: text('narration_person').notNull().default(''),
  narratorVoicePath: text('narrator_voice_path').notNull().default(''),
  ...timestamps,
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(current_timestamp)`),
})

export type Series = typeof series.$inferSelect
export type NewSeries = typeof series.$inferInsert

export const chapters = sqliteTable(
  'chapters',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    seriesSlug: text('series_slug')
      .notNull()
      .references(() => series.slug),
    chapterNumber: integer('chapter_number').notNull(),
    // Denormalized convenience column mirroring the latest completed stage
    // (or "complete" once video exists) — cheap to maintain, used constantly
    // for library list views. Not a strict enum: valid values are whatever
    // stage names the orchestrator writes (see main/pipeline/run.ts).
    status: text('status').notNull().default('pending'),
    panelCount: integer('panel_count').notNull().default(0),
    videoAssetId: text('video_asset_id').references(() => assets.id),
    sourceUrl: text('source_url'),
    rawImageAssetId: text('raw_image_asset_id').references(() => assets.id),
    ...timestamps,
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (t) => [
    uniqueIndex('chapters_series_slug_chapter_number_unique').on(t.seriesSlug, t.chapterNumber),
    index('chapters_series_slug_idx').on(t.seriesSlug),
  ],
)

export type Chapter = typeof chapters.$inferSelect
export type NewChapter = typeof chapters.$inferInsert

/**
 * Chunk stage creates exactly one default scene per chapter and assigns every
 * panel to it — real scene segmentation doesn't exist in the Python app either,
 * this is schema-only groundwork for later, not a feature to build now.
 */
export const scenes = sqliteTable(
  'scenes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    chapterId: integer('chapter_id')
      .notNull()
      .references(() => chapters.id),
    sceneIndex: integer('scene_index').notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('scenes_chapter_id_scene_index_unique').on(t.chapterId, t.sceneIndex)],
)

export type Scene = typeof scenes.$inferSelect
export type NewScene = typeof scenes.$inferInsert

export const panels = sqliteTable(
  'panels',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    chapterId: integer('chapter_id')
      .notNull()
      .references(() => chapters.id),
    sceneId: integer('scene_id')
      .notNull()
      .references(() => scenes.id),
    panelIndex: integer('panel_index').notNull(),
    // No stored crop: the bbox below + the chapter's raw image ARE the panel.
    // Every consumer (vision, video, thumbnail, the gallery) cuts it live via
    // main/shared/media/panelImage.ts, same as the Python app's dynamic
    // `/media/panel/<slug>/<ch>/<idx>` route. Pre-cropping cost one PNG per
    // panel on disk for bytes that are already in the raw image.
    bboxX1: integer('bbox_x1'),
    bboxY1: integer('bbox_y1'),
    bboxX2: integer('bbox_x2'),
    bboxY2: integer('bbox_y2'),
    trimBbox: text('trim_bbox'), // JSON-encoded [x1, y1, x2, y2]
    width: integer('width'),
    height: integer('height'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('panels_chapter_id_panel_index_unique').on(t.chapterId, t.panelIndex),
    index('panels_chapter_id_idx').on(t.chapterId),
    index('panels_scene_id_idx').on(t.sceneId),
  ],
)

export type Panel = typeof panels.$inferSelect
export type NewPanel = typeof panels.$inferInsert

// --- Pipeline outputs: one versioned table per stage -------------------------

export const visionResults = sqliteTable(
  'vision_results',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    panelId: integer('panel_id')
      .notNull()
      .references(() => panels.id),
    // "Current" output for a panel = latest row by createdAt/version — no
    // separate prompt-registry table, just enough to know a newer vision run
    // superseded an older one.
    version: integer('version').notNull().default(1),
    model: text('model').notNull().default(''),
    scene: text('scene'),
    continuity: text('continuity'),
    environment: text('environment'),
    characterDialogue: text('character_dialogue'),
    isMeaningful: integer('is_meaningful', { mode: 'boolean' }).notNull().default(true),
    extractionFailed: integer('extraction_failed', { mode: 'boolean' }).notNull().default(false),
    skipReason: text('skip_reason'),
    ...timestamps,
  },
  (t) => [index('vision_results_panel_id_idx').on(t.panelId)],
)

export type VisionResult = typeof visionResults.$inferSelect
export type NewVisionResult = typeof visionResults.$inferInsert

export const narrationResults = sqliteTable(
  'narration_results',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    panelId: integer('panel_id')
      .notNull()
      .references(() => panels.id),
    version: integer('version').notNull().default(1),
    text: text('text').notNull().default(''),
    emotion: text('emotion').notNull().default('neutral'),
    intensity: real('intensity').notNull().default(0),
    // LLM-stage duration *estimate* — kept for parity/debugging. The video
    // stage does NOT read this; it uses audio_results.durationSeconds (the
    // actual synthesized wav length) instead. Don't conflate the two.
    duration: real('duration'),
    voiceSpeed: real('voice_speed'),
    voiceTension: real('voice_tension'),
    // Target pause computed by pacing — distinct from audio_results.appliedPause,
    // which is what TTS actually used (it has its own override path).
    voicePause: real('voice_pause'),
    exaggeration: real('exaggeration'),
    delivery: text('delivery'),
    openHook: text('open_hook'),
    resolvedHook: text('resolved_hook'),
    ...timestamps,
  },
  (t) => [index('narration_results_panel_id_idx').on(t.panelId)],
)

export type NarrationResult = typeof narrationResults.$inferSelect
export type NewNarrationResult = typeof narrationResults.$inferInsert

export const audioResults = sqliteTable(
  'audio_results',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    panelId: integer('panel_id')
      .notNull()
      .references(() => panels.id),
    // Which narration version this audio was synthesized from.
    narrationResultId: integer('narration_result_id')
      .notNull()
      .references(() => narrationResults.id),
    voice: text('voice').notNull().default(''),
    speed: real('speed').notNull().default(1),
    // No stored wav: this row is the *metadata* of a synthesis (duration/pause
    // are what the video stage needs), and the wav itself lives in scratch
    // (`storage/tmp`, cleared on startup) via ttsSynth.ts::panelAudioPath.
    // Panel audio is an intermediate — the chapter video is the artifact that
    // keeps it — so it gets re-synthesized on demand instead of stored.
    // The pause TTS actually applied (derived from narration_results.voicePause,
    // with its own override when narration is empty) — this + durationSeconds,
    // not narration_results.duration, are what the video stage consumes for
    // clip timing.
    appliedPause: real('applied_pause'),
    durationSeconds: real('duration_seconds'),
    ...timestamps,
  },
  (t) => [index('audio_results_panel_id_idx').on(t.panelId)],
)

export type AudioResult = typeof audioResults.$inferSelect
export type NewAudioResult = typeof audioResults.$inferInsert

/**
 * A user-picked group of a series' already-rendered chapters, concatenated
 * into its own upload-length video — "Chapters 7-12" as a unit, distinct from
 * both a single `chapters.videoAssetId` and the series' single `full_recap`
 * artifact (which is always *every* complete chapter).
 *
 * `chapterIdsJson` is an ordered JSON array of `chapters.id`, same convention
 * as `panels.trimBbox` — a join table would only earn its keep if membership
 * needed its own metadata, and it doesn't: order + presence is everything a
 * concat render needs. Deliberately not folded into the `artifacts` table:
 * unlike an artifact, a range also owns real state of its own (its label, its
 * chapter selection) that isn't a byproduct of some other row.
 */
export const chapterRanges = sqliteTable(
  'chapter_ranges',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    seriesSlug: text('series_slug')
      .notNull()
      .references(() => series.slug),
    label: text('label').notNull().default(''),
    chapterIdsJson: text('chapter_ids_json').notNull(),
    // Generated (then user-editable) end-credits narration line — a short
    // subscribe/like/comment pivot that continues from the last member
    // chapter's closing narration. Null until generated; render() only
    // appends an end-credits segment when this AND series.endCreditsAssetId
    // are both set, so a range with neither renders exactly as before.
    outroText: text('outro_text'),
    // A "PT 2"-style badge stamped on a COPY of the series' thumbnail — not a
    // fresh AI image, no LLM/Pollinations call. See
    // main/features/thumbnail/overlay.ts::applyPartLabel.
    partLabel: text('part_label'),
    thumbnailAssetId: text('thumbnail_asset_id').references(() => assets.id),
    status: text('status', { enum: ['pending', 'rendering', 'complete', 'failed'] })
      .notNull()
      .default('pending'),
    videoAssetId: text('video_asset_id').references(() => assets.id),
    ...timestamps,
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (t) => [index('chapter_ranges_series_slug_idx').on(t.seriesSlug)],
)

export type ChapterRange = typeof chapterRanges.$inferSelect
export type NewChapterRange = typeof chapterRanges.$inferInsert

// --- Characters ---------------------------------------------------------------

export const characters = sqliteTable(
  'characters',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    seriesSlug: text('series_slug')
      .notNull()
      .references(() => series.slug),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    firstSeenChapter: integer('first_seen_chapter').notNull().default(0),
    firstSeenPanel: integer('first_seen_panel').notNull().default(0),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('characters_series_slug_name_unique').on(t.seriesSlug, t.name),
    index('characters_series_slug_idx').on(t.seriesSlug),
  ],
)

export type CharacterRow = typeof characters.$inferSelect
export type NewCharacterRow = typeof characters.$inferInsert

/**
 * Replaces `Character.face_base64`. A character can have several reference
 * images (front/side/expressions/…); the data migration produces exactly one
 * per character, matching today's single-face storage.
 */
export const characterReferences = sqliteTable(
  'character_references',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    characterId: integer('character_id')
      .notNull()
      .references(() => characters.id),
    assetId: text('asset_id')
      .notNull()
      .references(() => assets.id),
    label: text('label').notNull().default(''),
    ...timestamps,
  },
  (t) => [index('character_references_character_id_idx').on(t.characterId)],
)

export type CharacterReference = typeof characterReferences.$inferSelect
export type NewCharacterReference = typeof characterReferences.$inferInsert

// --- Cast (replaces characters + character_references) -------------------------

/**
 * Replacement for `characters`, carrying the CV identification data the old
 * table has nowhere to put. Same identity fields, plus a cached face centroid.
 *
 * `centroid` is the mean of this member's centred reference embeddings — the
 * scoring that measurably beat both a single reference and max-over-references
 * (see cv-character-id/PLAN.md "Phase 0 result"). It is a **cache, not a source
 * of truth**: the truth is the per-reference vectors in `cast_member_refs`.
 *
 * `centroidMean` is stored beside it and is not optional. Centring subtracts a
 * corpus mean and renormalizes, so a centroid is only comparable against the
 * exact mean it was derived from — a bare centroid silently drifts as the
 * gallery grows. Duplicating the mean per member (a few KB across a series)
 * buys self-describing rows and avoids a third table.
 *
 * `embeddingModel` invalidates everything above when the encoder changes. A
 * swap (e.g. CLIP -> a Danbooru-trained encoder) makes every stored vector
 * meaningless, and without this tag the failure is silent: plausible numbers,
 * wrong names.
 */
export const castMembers = sqliteTable(
  'cast_members',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    seriesSlug: text('series_slug')
      .notNull()
      .references(() => series.slug),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    firstSeenChapter: integer('first_seen_chapter').notNull().default(0),
    firstSeenPanel: integer('first_seen_panel').notNull().default(0),
    /** Float32LE bytes. Null until the member has at least one embedded reference. */
    centroid: blob('centroid', { mode: 'buffer' }),
    /** Float32LE bytes: the corpus mean `centroid` was centred against. */
    centroidMean: blob('centroid_mean', { mode: 'buffer' }),
    embeddingModel: text('embedding_model'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('cast_members_series_slug_name_unique').on(t.seriesSlug, t.name),
    index('cast_members_series_slug_idx').on(t.seriesSlug),
  ],
)

export type CastMember = typeof castMembers.$inferSelect
export type NewCastMember = typeof castMembers.$inferInsert

/**
 * Replacement for `character_references`. One row per reference face image.
 *
 * `assetId` stays a real, queryable column rather than being folded into a JSON
 * blob on `cast_members`: `sweepOrphanedAssets()` finds live assets by selecting
 * `assetId` from every owning table, so a reference the sweep can't see is a
 * face image deleted at next startup. That constraint is why this is a separate
 * table at all.
 *
 * `chapterNumber` records where the reference came from, so a character whose
 * art drifts across a long series can carry several references from different
 * points rather than one averaged-out face.
 */
export const castMemberRefs = sqliteTable(
  'cast_member_refs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    castMemberId: integer('cast_member_id')
      .notNull()
      .references(() => castMembers.id),
    assetId: text('asset_id')
      .notNull()
      .references(() => assets.id),
    /** Free text: 'front' | 'profile' | 'face' | …, whatever enrolment records. */
    label: text('label').notNull().default(''),
    /** Float32LE bytes, uncentred. Null until embedded. */
    embedding: blob('embedding', { mode: 'buffer' }),
    chapterNumber: integer('chapter_number').notNull().default(0),
    ...timestamps,
  },
  (t) => [index('cast_member_refs_cast_member_id_idx').on(t.castMemberId)],
)

export type CastMemberRef = typeof castMemberRefs.$inferSelect
export type NewCastMemberRef = typeof castMemberRefs.$inferInsert

// --- Story memory & chapter summaries -----------------------------------------

/**
 * Replaces the old `StoryState` key/value row store. `stateJson` holds the
 * same three keys Python reads/writes today (totalSummary, openHooks,
 * recentChunks) as one JSON blob — no information loss, just one row instead
 * of N.
 */
export const storyState = sqliteTable('story_state', {
  seriesSlug: text('series_slug')
    .primaryKey()
    .references(() => series.slug),
  stateJson: text('state_json')
    .notNull()
    .default(sql`'{"totalSummary":"","openHooks":[],"recentChunks":[]}'`),
  version: integer('version').notNull().default(1),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(current_timestamp)`),
})

export type StoryState = typeof storyState.$inferSelect
export type NewStoryState = typeof storyState.$inferInsert

/** Replaces the single `Chapter.summary` column with versioned, typed summaries. */
export const chapterSummaries = sqliteTable(
  'chapter_summaries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    chapterId: integer('chapter_id')
      .notNull()
      .references(() => chapters.id),
    type: text('type').notNull(), // e.g. 'narration' | 'story'
    version: integer('version').notNull().default(1),
    text: text('text').notNull().default(''),
    ...timestamps,
  },
  (t) => [index('chapter_summaries_chapter_id_type_idx').on(t.chapterId, t.type)],
)

export type ChapterSummary = typeof chapterSummaries.$inferSelect
export type NewChapterSummary = typeof chapterSummaries.$inferInsert

// --- Artifacts & jobs -----------------------------------------------------------

/**
 * Polymorphic, chapter/series-scoped named outputs that don't already have a
 * dedicated table (chapter video, full recap, thumbnail) — deliberately NOT
 * per-panel audio, which isn't an artifact at all: it's scratch, regenerated
 * on demand (see `audio_results`).
 *
 * `role` (not `kind`) on purpose: `assets.kind` is a physical MIME family
 * (image/audio/video/file); `role` is a semantic label (chapter_video/
 * full_recap/thumbnail). Conflating the two was flagged as a real bug risk
 * during design review.
 *
 * `entityId` is a plain string (chapter id or series slug depending on
 * `entityType`) rather than two nullable FK columns — the usual trade-off of a
 * polymorphic association: no FK constraint on this column, enforced instead
 * by the explicit recordChapterVideo()/recordFullRecap()/recordThumbnail()
 * functions in main/shared/db/repository/artifacts.ts, never a generic dispatcher.
 */
export const artifacts = sqliteTable(
  'artifacts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    entityType: text('entity_type', { enum: ['chapter', 'series'] }).notNull(),
    entityId: text('entity_id').notNull(),
    role: text('role', { enum: ['chapter_video', 'full_recap', 'thumbnail'] }).notNull(),
    assetId: text('asset_id')
      .notNull()
      .references(() => assets.id),
    version: integer('version').notNull().default(1),
    ...timestamps,
  },
  (t) => [index('artifacts_entity_type_entity_id_role_idx').on(t.entityType, t.entityId, t.role)],
)

export type Artifact = typeof artifacts.$inferSelect
export type NewArtifact = typeof artifacts.$inferInsert

/**
 * Append-only execution log — replaces `ChapterStage`. `type` enumerates the
 * real units of work; "run full pipeline" / "resume from stage X" are
 * orchestrator-level actions (main/pipeline/run.ts) that create a *sequence*
 * of these rows, not a job type of their own. "Current stage status" for
 * resume logic is a derived read (latest row per entityId+type), not a second
 * denormalized table to keep in sync — see main/shared/db/repository/jobs.ts.
 */
export const jobs = sqliteTable(
  'jobs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    type: text('type', {
      enum: ['chunk', 'vision', 'narration', 'tts', 'video', 'thumbnail', 'panel_narration_refresh'],
    }).notNull(),
    entityType: text('entity_type', { enum: ['chapter', 'series', 'panel'] }).notNull(),
    entityId: text('entity_id').notNull(),
    status: text('status', {
      enum: ['pending', 'running', 'done', 'failed', 'cancelled'],
    })
      .notNull()
      .default('pending'),
    priority: integer('priority').notNull().default(0),
    retryCount: integer('retry_count').notNull().default(0),
    // Reserved, unused for now — the pipeline is linear today. Not a real FK
    // (no self-reference) to keep this a plain nullable pointer.
    dependsOn: integer('depends_on'),
    payloadJson: text('payload_json'),
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
    error: text('error'),
    worker: text('worker'),
    ...timestamps,
  },
  (t) => [index('jobs_entity_type_entity_id_type_idx').on(t.entityType, t.entityId, t.type)],
)

export type Job = typeof jobs.$inferSelect
export type NewJob = typeof jobs.$inferInsert
