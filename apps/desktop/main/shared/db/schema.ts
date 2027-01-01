import { sql } from 'drizzle-orm'
import { blob, index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

/**
 * Drizzle table definitions. This is the single source of truth for the schema.
 * After editing, run `pnpm db:generate` to create a SQL migration in `drizzle/`.
 *
 * `panels` holds only metadata; each pipeline stage owns a separate, versioned
 * result table (`vision_results`, `narration_results`, `audio_results`), so
 * regenerating one stage's output never touches another's row.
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
  /**
   * Where the file came from, and therefore who may delete it.
   *
   * `generated` is a pipeline output (a rendered video, a thumbnail, a scraped
   * strip): it belongs to the row that points at it, and once nothing does,
   * `sweepOrphanedAssets()` reclaims it. `import` is a file the USER chose from
   * their disk — it is library material, so it survives having no references at
   * all. Without this split there is no asset library: an imported music bed
   * would be swept on the next startup for the crime of not being placed yet.
   */
  origin: text('origin', { enum: ['import', 'generated'] })
    .notNull()
    .default('generated'),
  mime: text('mime').notNull(),
  size: integer('size').notNull(),
  relPath: text('rel_path').notNull(),
  originalName: text('original_name'),
  hash: text('hash'), // reserved for future integrity / dedup
  ...timestamps,
})

export type AssetOrigin = 'import' | 'generated'
export type Asset = typeof assets.$inferSelect
export type NewAsset = typeof assets.$inferInsert

/**
 * Regenerable files beneath storage/cache. These are deliberately separate
 * from assets: an entry may be evicted at any time without losing creator
 * material or a completed render. The row makes eviction deterministic rather
 * than relying on filesystem atime (which many filesystems coalesce).
 */
export const cacheEntries = sqliteTable(
  'cache_entries',
  {
    relPath: text('rel_path').primaryKey(),
    kind: text('kind').notNull(),
    size: integer('size').notNull(),
    createdAtMs: integer('created_at_ms').notNull(),
    lastAccessedAtMs: integer('last_accessed_at_ms').notNull(),
  },
  (t) => [index('cache_entries_last_accessed_idx').on(t.lastAccessedAtMs)],
)

export type CacheEntry = typeof cacheEntries.$inferSelect

// --- Catalog: series / chapters / scenes / panels ---------------------------

export const series = sqliteTable('series', {
  slug: text('slug').primaryKey(),
  title: text('title').notNull().default(''),
  thumbnailAssetId: text('thumbnail_asset_id').references(() => assets.id),
  // The source's own cover (the Browse page's image), downloaded once so the library never
  // fetches it again. The default image until a thumbnail exists. See features/sources/cover.ts.
  coverAssetId: text('cover_asset_id').references(() => assets.id),
  // DEAD. Was a sha256 of the thumbnail's inputs, so a regenerate could skip
  // the model calls when nothing had changed — dropped when Generate became a
  // "give me a new image" button rather than a "make sure one exists" one.
  // Kept only because dropping a SQLite column costs a full table rebuild
  // (see the FK note in main/shared/db/index.ts); nothing reads it.
  thumbnailFingerprint: text('thumbnail_fingerprint'),
  // Where this series came from, if it was created via the Browse flow (main/features/sources) —
  // null for manually-created or hand-migrated series. Lets `series.syncChapters` re-fetch
  // the source's current chapter list and register anything not seen locally yet, without
  // the user having to re-search/re-browse. `sourceExternalId` is the source's own opaque id
  // (e.g. webtoons' titleNo, MangaDex's UUID) — see main/features/sources/types.ts's `externalId`.
  sourceId: text('source_id'),
  sourceExternalId: text('source_external_id'),
  // User-uploaded loop video (memes, b-roll,...) used as the visual background
  // for every chapter range's end-credits segment — see chapterRanges.outroText
  // and main/features/video/videoRender.ts::renderEndCredits. One per series, not per
  // range: it's a reusable channel asset, the outro line is what's per-range.
  endCreditsAssetId: text('end_credits_asset_id').references(() => assets.id),
  // Every chapter with a video, joined in order (pipeline/recapRender.ts). Built on request, never as a side effect
  // of a chapter render. Lived in the dropped `artifacts` table until plan 24.
  fullRecapAssetId: text('full_recap_asset_id').references(() => assets.id),
  // 'rendering' only while this process builds it (startup reclaims one a quit cut off). The key names the chapter
  // videos the recap was built from (features/video/recapPlan.ts), so a differing key = out of date.
  fullRecapStatus: text('full_recap_status', { enum: ['idle', 'rendering', 'complete', 'failed'] })
    .notNull()
    .default('idle'),
  fullRecapKey: text('full_recap_key'),
  genre: text('genre').notNull().default(''),
  defaultTone: text('default_tone').notNull().default(''),
  userHints: text('user_hints').notNull().default(''),
  narratorMode: text('narrator_mode').notNull().default(''),
  narrationPerson: text('narration_person').notNull().default(''),
  // narratorMode 'custom' (plan 33 P5): the creator's own voice, in place of a built-in mode's in <style>.
  // houseStyle false drops the shared house style too, leaving only the contract under it.
  narratorStyle: text('narrator_style').notNull().default(''),
  narratorHouseStyle: integer('narrator_house_style', { mode: 'boolean' }).notNull().default(true),
  narratorVoicePath: text('narrator_voice_path').notNull().default(''),
  // Video-only text removal (features/cleaning): 'off' | 'empty' (erase the text, keep the bubble).
  // Vision always reads the original crop.
  removeText: text('remove_text').notNull().default('off'),
  // The narrator's voice for this series as JSON (features/tts/voiceProfile.ts); null = the app default.
  voiceProfile: text('voice_profile'),
  // The creator's own direction for the series cover thumbnail — the same
  // field chapterRanges.thumbnailPrompt is for a range. See thumbnail/graph.ts.
  thumbnailPrompt: text('thumbnail_prompt').notNull().default(''),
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
    // watermarkKey() of the mark burned into that video ('' = none, null = rendered before watermarks).
    // Differs from the current setting = the video is out of date (plan 21).
    videoWatermark: text('video_watermark'),
    sourceUrl: text('source_url'),
    // The source's chapter title (plan 37 K1); null until pulled with one or backfilled.
    title: text('title'),
    // 'filler' = a side story: out of story memory, the series job and a range's default chapters.
    kind: text('kind', { enum: ['main', 'filler'] })
      .notNull()
      .default('main'),
    // 'user' = a person's decision, never overwritten by the classifier.
    kindSource: text('kind_source', { enum: ['auto', 'user'] })
      .notNull()
      .default('auto'),
    // K2: when the filler check ran (null = not asked yet, so the series job asks once), and why it was unsure (null = sure).
    kindCheckedAt: text('kind_checked_at'),
    kindUnsure: text('kind_unsure'),
    rawImageAssetId: text('raw_image_asset_id').references(() => assets.id),
    rawImageWidth: integer('raw_image_width'),
    rawImageHeight: integer('raw_image_height'),
    rawImageRevision: text('raw_image_revision'),
    ...timestamps,
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (t) => [
    // Also serves series-only lookups (leftmost prefix), so no separate series_slug index.
    uniqueIndex('chapters_series_slug_chapter_number_unique').on(t.seriesSlug, t.chapterNumber),
  ],
)

export type Chapter = typeof chapters.$inferSelect
export type NewChapter = typeof chapters.$inferInsert

/**
 * Per-series update-check state for the chapter poller (features/library/syncSeries.ts).
 * Absent row = watched, never checked — linking a source is the opt-in. `watched = false`
 * is the Chapters page's explicit off switch.
 */
export const seriesSyncs = sqliteTable('series_syncs', {
  seriesSlug: text('series_slug')
    .primaryKey()
    .references(() => series.slug, { onDelete: 'cascade' }),
  watched: integer('watched', { mode: 'boolean' }).notNull().default(true),
  lastCheckedAtMs: integer('last_checked_at_ms'),
  lastSuccessAtMs: integer('last_success_at_ms'),
  lastError: text('last_error'),
  failCount: integer('fail_count').notNull().default(0),
  lastSeenChapter: integer('last_seen_chapter'),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(current_timestamp)`),
})

export type SeriesSync = typeof seriesSyncs.$inferSelect

export const chapterImageStrips = sqliteTable(
  'chapter_image_strips',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    chapterId: integer('chapter_id')
      .notNull()
      .references(() => chapters.id),
    stripIndex: integer('strip_index').notNull(),
    assetId: text('asset_id')
      .notNull()
      .references(() => assets.id),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    offsetY: integer('offset_y').notNull(),
  },
  (t) => [uniqueIndex('chapter_image_strips_chapter_index_unique').on(t.chapterId, t.stripIndex)],
)

/**
 * An animated source image (a GIF in a webtoon episode). The strips hold one frame of it (`still_frame`), so every still consumer
 * works unchanged; this row keeps the original file and the chapter rows (px, after the ≤800 resize) it covers.
 * Which panel is animated is derived from the panel's box overlapping these rows (shared/media/panelAnimation.ts).
 */
export const chapterAnimations = sqliteTable(
  'chapter_animations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    chapterId: integer('chapter_id')
      .notNull()
      .references(() => chapters.id),
    assetId: text('asset_id')
      .notNull()
      .references(() => assets.id),
    top: integer('top').notNull(),
    height: integer('height').notNull(),
    frameCount: integer('frame_count').notNull(),
    durationMs: integer('duration_ms').notNull(),
    /** The source frame the strips hold: the one most unlike frame 0, since a GIF often opens on an empty frame. */
    stillFrame: integer('still_frame').notNull().default(0),
  },
  (t) => [index('chapter_animations_chapter_idx').on(t.chapterId)],
)

export type ChapterAnimation = typeof chapterAnimations.$inferSelect

export type ChapterImageStrip = typeof chapterImageStrips.$inferSelect
export type NewChapterImageStrip = typeof chapterImageStrips.$inferInsert

/**
 * Chunk stage creates exactly one default scene per chapter and assigns every
 * panel to it. Real scene segmentation does not exist yet — this is
 * schema-only groundwork, not a feature to build now.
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
    // main/shared/media/panelImage.ts. Pre-cropping cost one PNG per panel on
    // disk for bytes that are already in the raw image.
    bboxX1: integer('bbox_x1'),
    bboxY1: integer('bbox_y1'),
    bboxX2: integer('bbox_x2'),
    bboxY2: integer('bbox_y2'),
    // The video-framing rect, hand-drawn or model-predicted, in the PANEL
    // CROP's own pixel space (same space as panel_faces) — not the raw image.
    // A panel's bbox deliberately includes speech bubbles for vision to read;
    // this is the tighter/differently-shaped rect the video stage frames
    // instead. JSON-encoded [x1, y1, x2, y2]; null means "use the full panel".
    trimBbox: text('trim_bbox'),
    // The automatic framing rect, same JSON and same space as trimBbox. Null means NOT COMPUTED YET;
    // "the rule says keep the whole panel" is stored as [0,0,w,h], so "already done" never has to be
    // inferred. Consumers use trimBbox (a hand edit) first and this second; hand trims are never overwritten.
    autoTrimBbox: text('auto_trim_bbox'),
    // The panel model's own box, JSON [x1, y1, x2, y2] in the chapter image's px, written once by the chunk stage and
    // never by a hand move (panels.updateBbox*/movePanelBoxes only touch bbox_*). bbox != auto_bbox = a person moved it,
    // which is the ground truth eval:chunk judges the detector against. Null = chunked before this column, or drawn by hand.
    autoBbox: text('auto_bbox'),
    // What `frameCheck` (plan 37 B2) answered: JSON {choice, reason}. null = never asked, so a re-run never pays twice;
    // 'none' is the report's "a person should look". The frame it chose lives in auto_trim_bbox. Cleared with it.
    frameCheck: text('frame_check'),
    // The `facebubble@<version>` tag that last detected this panel's bubbles, or null for "not detected
    // yet". A panel with zero bubbles has no panel_bubbles rows to prove the detector ran, and without
    // this marker it would be re-detected every castId run (the trap reusableFaces' comment describes).
    bubblesModel: text('bubbles_model'),
    // castId's verdict that this panel is only lettering (a lone bubble, a caption card):
    // shared/media/textOnlyPanel.ts. null = not decided yet. Vision reads such a panel with OCR instead
    // of the vision model, and it never becomes a clip. Cleared with the bubbles when the crop moves.
    textOnly: integer('text_only', { mode: 'boolean' }),
    width: integer('width'),
    height: integer('height'),
    // The VideoEffect (main/features/video/effects.ts) assigned to this panel's clip —
    // empty means 'auto', the pre-Effects-dialog default (alternating pan + per-emotion
    // Ken Burns zoom). Set in bulk by video.effects.apply, one row at a time by nothing
    // else today.
    videoEffect: text('video_effect').notNull().default(''),
    // The editor's per-panel opt-out from the series' removeText (features/cleaning).
    keepText: integer('keep_text', { mode: 'boolean' }).notNull().default(false),
    ...timestamps,
  },
  (t) => [
    // Also serves chapter-only lookups (leftmost prefix).
    uniqueIndex('panels_chapter_id_panel_index_unique').on(t.chapterId, t.panelIndex),
    index('panels_scene_id_idx').on(t.sceneId),
  ],
)

export type Panel = typeof panels.$inferSelect
export type NewPanel = typeof panels.$inferInsert

/**
 * Speech bubbles and free text found by the facebubble detector, in the PANEL CROP's pixel space (the
 * same space as panel_faces). `text_free` is stored although framing ignores it: speaker matching or a
 * text feature will want it, and re-detecting costs a model pass. A pure function of the crop, so
 * `panels.updateBbox` drops the rows; deleting a panel cascades them.
 */
export const panelBubbles = sqliteTable(
  'panel_bubbles',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    panelId: integer('panel_id')
      .notNull()
      .references(() => panels.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['bubble', 'text_free'] }).notNull(),
    x1: integer('x1').notNull(),
    y1: integer('y1').notNull(),
    x2: integer('x2').notNull(),
    y2: integer('y2').notNull(),
    conf: real('conf').notNull().default(0),
    // Same idea as panel_faces.embeddingModel: which detector vintage wrote the row (`facebubble@<version>`
    // or `facebubble/dev`), so a model swap is visible instead of silently mixing boxes.
    model: text('model').notNull(),
  },
  (t) => [index('panel_bubbles_panel_id_idx').on(t.panelId)],
)

export type PanelBubble = typeof panelBubbles.$inferSelect
export type NewPanelBubble = typeof panelBubbles.$inferInsert

/**
 * Who speaks each bubble, as a PERSON confirmed it in the panel card (docs/training/speaker-assignment.md). This is
 * training data, so a row carries its own geometry (crop px, same space as panel_bubbles) instead of pointing at
 * panel_bubbles / panel_faces ids: those rows are replaced whenever the detector is re-run or retrained, which is
 * exactly when these labels are needed. The renderer matches a label back onto today's boxes (labelling/speakers.ts).
 * For the same reason a box here may have NO detection behind it: a bubble the detector missed, or a speaker's head
 * that is turned away, drawn by hand in the editor. Those live only in this table.
 * Only a moved crop invalidates them (`panels.updateBbox` clears the panel's rows).
 */
export const speakerLabels = sqliteTable(
  'speaker_labels',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    panelId: integer('panel_id')
      .notNull()
      .references(() => panels.id, { onDelete: 'cascade' }),
    bx1: integer('bx1').notNull(),
    by1: integer('by1').notNull(),
    bx2: integer('bx2').notNull(),
    by2: integer('by2').notNull(),
    // face = the speaker's face is in this panel (fx1..fy2 set); offscreen = a character speaks but has no face
    // here; narration = nobody speaks it (caption box, system window).
    speaker: text('speaker', { enum: ['face', 'offscreen', 'narration'] }).notNull(),
    // An inner thought, not said aloud. It still has an owner (face / offscreen); never set with 'narration'.
    thought: integer('thought', { mode: 'boolean' }).notNull().default(false),
    fx1: integer('fx1'),
    fy1: integer('fy1'),
    fx2: integer('fx2'),
    fy2: integer('fy2'),
    ...timestamps,
  },
  (t) => [index('speaker_labels_panel_id_idx').on(t.panelId)],
)

export type SpeakerLabel = typeof speakerLabels.$inferSelect
export type NewSpeakerLabel = typeof speakerLabels.$inferInsert

// --- Hand labels for the next facebubble model (dev builds only, plan 29) -------
//
// A row in text_reviews means a person checked every piece of free text on the panel: text_labels then holds the
// panel's FULL text set (detected boxes kept, false ones dropped, missed ones drawn), not only the additions, so
// "no other text here" is a label too. A reviewed panel with no text has a review row and no boxes. Like
// speaker_labels the boxes are stored, never panel_bubbles ids: those rows are replaced on every re-detection.
// `text_only` is the person's verdict, kept apart from panels.text_only (castId's rule writes that one too).
// panels.updateBbox clears both: the boxes describe pixels that moved.
export const textReviews = sqliteTable('text_reviews', {
  panelId: integer('panel_id')
    .primaryKey()
    .references(() => panels.id, { onDelete: 'cascade' }),
  textOnly: integer('text_only', { mode: 'boolean' }).notNull(),
  ...timestamps,
})

export const textLabels = sqliteTable(
  'text_labels',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    panelId: integer('panel_id')
      .notNull()
      .references(() => panels.id, { onDelete: 'cascade' }),
    x1: integer('x1').notNull(),
    y1: integer('y1').notNull(),
    x2: integer('x2').notNull(),
    y2: integer('y2').notNull(),
    ...timestamps,
  },
  (t) => [index('text_labels_panel_id_idx').on(t.panelId)],
)

export type TextReview = typeof textReviews.$inferSelect
export type TextLabel = typeof textLabels.$inferSelect

// Hand-labelled panel orientation (dev builds only): one row per checked panel, even when it is upright, so
// "checked, no rotation" and "never looked at" stay different (like text_reviews). quarter_turns is clockwise
// quarter turns (0-3) that make the crop upright. The crop's orientation does not change when a box moves,
// so `panels.updateBbox` keeps it; deleting a panel cascades it.
export const panelRotations = sqliteTable('panel_rotations', {
  panelId: integer('panel_id')
    .primaryKey()
    .references(() => panels.id, { onDelete: 'cascade' }),
  quarterTurns: integer('quarter_turns').notNull(),
  ...timestamps,
})

export type PanelRotation = typeof panelRotations.$inferSelect
export type NewPanelRotation = typeof panelRotations.$inferInsert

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
    /** ISO 639-1 (shared/language). One panel may hold a row per language; existing rows are English. */
    language: text('language').notNull().default('en'),
    /**
     * For a non-English row: the English row it was re-narrated from. Null for the English original.
     * Deliberately NOT a foreign key: re-narrating English deletes the old English rows, and an FK would refuse
     * that (or cascade the other language away). A source id that no longer is the panel's latest English row
     * means this row is stale.
     */
    sourceNarrationId: integer('source_narration_id'),
    ...timestamps,
  },
  (t) => [
    index('narration_results_panel_id_idx').on(t.panelId),
    index('narration_results_panel_language_idx').on(t.panelId, t.language, t.id),
  ],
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
    // A billed voice's wav is the exception: it sits in `storage/voice/`, kept.
    // The pause TTS actually applied (derived from narration_results.voicePause,
    // with its own override when narration is empty) — this + durationSeconds,
    // not narration_results.duration, are what the video stage consumes for
    // clip timing.
    appliedPause: real('applied_pause'),
    durationSeconds: real('duration_seconds'),
    /** The forced aligner's per-word timings as JSON; null = not aligned. Replaced with the row, so never stale. */
    wordTimings: text('word_timings'),
    /** Model tag of the aligner that produced `wordTimings` (null = not aligned). */
    aligner: text('aligner'),
    /**
     * JSON string[]: the vendor's ids for the requests that voiced this audio, in order (ElevenLabs only, plan 35).
     * A neighbouring panel voiced later stitches to them; null = the engine gives none. They expire after two
     * hours on the vendor's side, which is why `created_at` is read with them (features/tts/continuity.ts).
     */
    speechRequestIds: text('speech_request_ids'),
    ...timestamps,
  },
  (t) => [index('audio_results_panel_id_idx').on(t.panelId)],
)

export type AudioResult = typeof audioResults.$inferSelect
export type NewAudioResult = typeof audioResults.$inferInsert

/**
 * A user-picked group of a series' already-rendered chapters, concatenated
 * into its own upload-length video — "Chapters 7-12" as a unit, distinct from
 * both a single `chapters.videoAssetId` and the series' single `fullRecapAssetId`
 * (which is always *every* complete chapter).
 *
 * `chapterIdsJson` is an ordered JSON array of `chapters.id`, same convention
 * as `panels.trimBbox` — a join table would only earn its keep if membership
 * needed its own metadata, and it doesn't: order + presence is everything a
 * concat render needs.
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
    // The creator's direction for that line ("plug the discord", "tease the
    // tournament arc"). Same shape as thumbnailPrompt: saved so "Write another"
    // reuses it, and the HARD RULES in prompts/outro.ts still win over it.
    outroPrompt: text('outro_prompt').notNull().default(''),
    // The cold-open intro before the first chapter (features/video/intro.ts, plan 22). The script is the
    // creator-reviewed beats (introScript.ts IntroScript JSON, null = none generated); render prepends it only
    // while `introEnabled`. `introAssetId` is the rendered intro, reused while `introKey` still matches.
    introEnabled: integer('intro_enabled', { mode: 'boolean' }).notNull().default(false),
    introStyle: text('intro_style', { enum: ['hook', 'hook_recap'] })
      .notNull()
      .default('hook_recap'),
    introAsk: text('intro_ask', { enum: ['none', 'subscribe', 'comment'] })
      .notNull()
      .default('none'),
    introPrompt: text('intro_prompt').notNull().default(''),
    introScript: text('intro_script'),
    introAssetId: text('intro_asset_id').references(() => assets.id),
    introKey: text('intro_key'),
    // Subtitle cues of that rendered intro (SubtitleCue[] JSON), measured from each beat's voiced audio.
    introCues: text('intro_cues'),
    // The introKey burned into `videoAssetId` ('' or null = rendered without an intro). saveSrt reads it, so a
    // range's subtitles never describe an intro its video does not have.
    videoIntroKey: text('video_intro_key'),
    // The text drawn INTO this range's thumbnail, in bold, by the image model
    // ("Chapters 7-12"). It used to be a "PT 2" badge composited onto a copy of
    // the series thumbnail; the range now generates its own image from its own
    // chapters. See main/features/thumbnail/thumbnail.ts.
    partLabel: text('part_label'),
    // The creator's own direction for this range's thumbnail ("use the ch 40
    // betrayal", "night, rain, her alone"). Steers both which moment is picked
    // and how it is drawn; the safety limits still win. Saved so Regenerate
    // keeps it.
    thumbnailPrompt: text('thumbnail_prompt').notNull().default(''),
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

/**
 * A short (plan 32): one vertical reel written from a series' chapters, voiced once, cut to the music's drop.
 * Rendered to two files (with music, voice only). The script is features/shorts/script.ts's ShortScript JSON.
 */
export const shorts = sqliteTable(
  'shorts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    seriesSlug: text('series_slug')
      .notNull()
      .references(() => series.slug),
    title: text('title').notNull().default(''),
    status: text('status', { enum: ['draft', 'rendering', 'rendered', 'failed'] })
      .notNull()
      .default('draft'),
    // The creator's steer for the writer ("comedy, the misunderstandings"); saved so "Generate another" reuses it.
    direction: text('direction').notNull().default(''),
    // ShortScript JSON. The default is an empty script; parseShortScript fills in the default call to action.
    script: text('script').notNull().default('{"version":1,"chapters":[],"sentences":[],"cta":"","postCopy":""}'),
    musicAssetId: text('music_asset_id').references(() => assets.id),
    // The chosen drop's time in the track. A time, not an index into the detected drops, so re-analysis cannot repoint it.
    dropSeconds: real('drop_seconds'),
    // The user's offset (dB) from the levelled music bed.
    musicLevelDb: real('music_level_db').notNull().default(0),
    // The user's knob on top of the series voice profile's speed.
    voiceSpeed: real('voice_speed').notNull().default(1),
    videoAssetId: text('video_asset_id').references(() => assets.id),
    voiceOnlyAssetId: text('voice_only_asset_id').references(() => assets.id),
    // Script + knobs + voice profile the files were rendered from; an unchanged short is not re-rendered.
    renderKey: text('render_key').notNull().default(''),
    error: text('error'),
    ...timestamps,
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (t) => [index('shorts_series_slug_idx').on(t.seriesSlug)],
)

export type Short = typeof shorts.$inferSelect
export type NewShort = typeof shorts.$inferInsert

// --- Characters ---------------------------------------------------------------

// --- Cast ---------------------------------------------------------------------

/**
 * Replacement for `characters`, carrying the CV identification data the old
 * table has nowhere to put. Same identity fields, plus a cached face centroid.
 *
 * `centroid` is the mean of this member's centred reference embeddings — the
 * scoring that measurably beat both a single reference and max-over-references
 * (leave-one-out over 15 hand-verified faces: 14/15 cleared the gap bar against
 * 13/15 for a single reference and 12/15 for max-over-references, which grows
 * with the reference count and so favours whoever has most). It is a **cache, not a source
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
    /**
     * Other names the story uses for this same person — JSON string array.
     *
     * Identity used to be keyed on `name` alone (the unique index below, plus
     * `getCastMemberByName`), so the moment narration said "Michael" for a
     * character enrolled as "Mickey", the lookup missed and a SECOND member was
     * created for a face already in the gallery. That is where
     * `Niccolo (Nico)`, `Valentine (Val)` and `Cassiel Angelini (Cassiel)` come
     * from — the parentheses are a human working around it by hand.
     *
     * A name can no longer create an identity: the face vector decides who
     * someone is (see faceVector.triageFace) and a new name for a known face is
     * recorded here instead of forking a member.
     */
    aliases: text('aliases').notNull().default('[]'),
    description: text('description').notNull().default(''),
    firstSeenChapter: integer('first_seen_chapter').notNull().default(0),
    firstSeenPanel: integer('first_seen_panel').notNull().default(0),
    /** Float32LE bytes. Null until the member has at least one embedded reference. */
    centroid: blob('centroid', { mode: 'buffer' }),
    /** Float32LE bytes: the corpus mean `centroid` was centred against. */
    centroidMean: blob('centroid_mean', { mode: 'buffer' }),
    /**
     * Length of the centred reference mean BEFORE `centroid` renormalized it —
     * this member's own score scale, and the number that makes scores
     * comparable BETWEEN members.
     *
     * It equals `sqrt((1 + (k-1)·ρ)/k)` for k references of average pairwise
     * similarity ρ, i.e. it is decided by how MANY references a member has and
     * how varied they are, and says nothing about how recognizable they are.
     * Measured on the live gallery: a perfect self-match is worth 0.865 to a
     * 2-reference member and 0.458 to a 23-reference one. A single global gap
     * threshold across those two scales is what made one character abstain on
     * faces it had ranked first and another claim every stranger.
     *
     * `matchAgainstGallery` divides by it. Null until embedded (and for rows
     * written before it existed, which `refreshSeriesEmbeddings` backfills).
     */
    centroidScale: real('centroid_scale'),
    embeddingModel: text('embedding_model'),
    ...timestamps,
  },
  (t) => [
    // Also serves series-only lookups (leftmost prefix).
    uniqueIndex('cast_members_series_slug_name_unique').on(t.seriesSlug, t.name),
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
    /**
     * The `panel_faces.id` this reference was cut from, when it came from
     * tagging a detected face — so un-tagging that face can take the reference
     * back out again.
     *
     * Without it, un-assigning a wrong tag left the reference it had enrolled
     * in the gallery forever: measured on the live registry, 27 of 122
     * references (22%) sit closer to a RIVAL member than to their own, and a
     * 2-reference character poisoned this way claimed every face that shared
     * her hair colour.
     *
     * A plain integer, deliberately NOT an FK: `panel_faces` rows are replaced
     * when a panel is re-DETECTED and dropped by `panels.updateBbox`, so a real
     * constraint would either block those deletes or cascade into the gallery.
     * A dangling id is harmless — it just finds nothing, and ids are never
     * reused (AUTOINCREMENT). Re-IDENTIFYING keeps the rows, so the link
     * survives castId re-runs.
     */
    sourceFaceId: integer('source_face_id'),
    chapterNumber: integer('chapter_number').notNull().default(0),
    ...timestamps,
  },
  (t) => [index('cast_member_refs_cast_member_id_idx').on(t.castMemberId)],
)

export type CastMemberRef = typeof castMemberRefs.$inferSelect
export type NewCastMemberRef = typeof castMemberRefs.$inferInsert

/**
 * A chapter's unnamed faces clustered into "one person", written by `castId`.
 *
 * Replaces asking a model who ONE crop is — the crop is a face box plus margin,
 * so any name written in the panel is outside it. A group turns that into "who
 * are these 14 panels", which is answerable and text-only.
 *
 * Per chapter: a cross-chapter group would compound a bad merge into every
 * later chapter; per-chapter a bad group costs one deferral.
 *
 * `simThreshold`/`embeddingModel` are provenance — without them a threshold
 * change makes old groups uninterpretable, same as `panel_faces.gap`.
 */
export const faceGroups = sqliteTable(
  'face_groups',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    chapterId: integer('chapter_id')
      .notNull()
      .references(() => chapters.id),
    /** 'unresolved' until a human or the model decides; 'ignored' = scenery. */
    status: text('status', { enum: ['unresolved', 'named', 'ignored'] })
      .notNull()
      .default('unresolved'),
    /** Set when status = 'named'. Cleared by `deleteCastMember` before its delete. */
    castMemberId: integer('cast_member_id').references(() => castMembers.id),
    resolvedBy: text('resolved_by', { enum: ['human', 'model'] }),
    simThreshold: real('sim_threshold').notNull(),
    embeddingModel: text('embedding_model').notNull(),
    ...timestamps,
  },
  (t) => [index('face_groups_chapter_id_idx').on(t.chapterId), index('face_groups_cast_member_id_idx').on(t.castMemberId)],
)

export type FaceGroup = typeof faceGroups.$inferSelect
export type NewFaceGroup = typeof faceGroups.$inferInsert

/**
 * Output of the `castId` stage: one row per face the detector found in a panel.
 *
 * Coordinates are in the **panel crop's** own pixel space, not the chapter raw
 * image's — the same space `panelCropBuffer` produces and the renderer displays,
 * so the UI can position a box as a percentage of the panel's own width/height
 * without knowing anything about the parent image.
 *
 * `name` is null when the match was too close to call; `best` always holds what
 * it would have guessed. Keeping the rejected guess is what makes a bad
 * threshold diagnosable instead of invisible — an abstention that was actually
 * right looks identical to a real unknown otherwise.
 */
export const panelFaces = sqliteTable(
  'panel_faces',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    panelId: integer('panel_id')
      .notNull()
      .references(() => panels.id),
    x1: integer('x1').notNull(),
    y1: integer('y1').notNull(),
    x2: integer('x2').notNull(),
    y2: integer('y2').notNull(),
    name: text('name'),
    best: text('best').notNull().default(''),
    /** Best-vs-runner-up margin; the value the accept/abstain decision was made on. */
    gap: real('gap').notNull().default(0),
    detectConf: real('detect_conf').notNull().default(0),
    /**
     * Float32LE bytes: this crop's encoder output, cached so re-identifying a
     * chapter against a grown gallery is vector math instead of a fresh
     * detector + encoder pass (a ~2 minute stage against milliseconds). The
     * detector boxes above are the other half of that cache. Both are a pure
     * function of the panel crop, so `panels.updateBbox` drops the rows.
     */
    embedding: blob('embedding', { mode: 'buffer' }),
    /**
     * Which encoder this row's vintage belongs to — the same silent-failure
     * guard as `cast_members.embeddingModel`. Set even when `embedding` is null
     * (a face too small to be worth encoding): it marks the row as current, so
     * the reuse check is one rule rather than two.
     */
    embeddingModel: text('embedding_model'),
    /**
     * The identity group this face was clustered into, or null — a named face
     * needs no group, and one too small to embed cannot be clustered.
     */
    groupId: integer('group_id').references(() => faceGroups.id),
    /**
     * A name a person took OFF this face ("this is not davina"). Automated
     * naming — castId, group matching, castResolve — never puts it back.
     *
     * Before this, un-assigning recorded nothing: the next castId run looked at
     * an unnamed face, matched it to the same wrong member, and silently undid
     * the correction. It is also the only cheap source of human-verified
     * negatives the face-recognition eval has (docs/plans/desktop/08).
     */
    rejectedName: text('rejected_name'),
    /**
     * The name castId itself gave (plan 37 C1), kept when a person retags or clears the face: `name` is the final
     * word, this is the machine's, and the pair is the only record of how often castId is wrong. Null = castId
     * named nothing here. Set by castId's three naming paths, cleared when its own chapter check withdraws one.
     */
    autoName: text('auto_name'),
    /**
     * What `faceCheck` (plan 37 C2) decided about this face: 'right' (kept), 'retagged' (name changed to another
     * candidate), 'new' (untagged: nobody in the cast; re-identify leaves it alone), 'unsure' (left as it is, for the
     * job report). Null = never asked. 'retagged' and 'new' keep the face out of reference admission.
     */
    checkVerdict: text('check_verdict', { enum: ['right', 'retagged', 'new', 'unsure'] }),
    checkReason: text('check_reason'),
    ...timestamps,
  },
  (t) => [index('panel_faces_panel_id_idx').on(t.panelId), index('panel_faces_group_id_idx').on(t.groupId)],
)

export type PanelFace = typeof panelFaces.$inferSelect
export type NewPanelFace = typeof panelFaces.$inferInsert

// --- Story memory & chapter summaries -----------------------------------------
//
// Story memory is read per chapter (features/narration/storyMemory.ts, plan 31): `chapter_summaries` keeps a
// chapter's `story` summary, its one-sentence `line` and its open `threads`; `character_notes` keeps who each
// cast member is to the story, as of the chapter that last changed it. Nothing is a series-wide blob, so a chapter
// narrated again never reads what later chapters wrote.

/**
 * Who a cast member is to the story — what they want, how they stand with the others, their running bit — as of
 * `chapterNumber`. One row per chapter in which the note changed; the note as of chapter N is the latest row
 * before N. Deleted with the member; a merge moves the rows (castMaintenance.mergeCastMembers).
 */
export const characterNotes = sqliteTable(
  'character_notes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    castMemberId: integer('cast_member_id')
      .notNull()
      .references(() => castMembers.id, { onDelete: 'cascade' }),
    chapterNumber: integer('chapter_number').notNull(),
    note: text('note').notNull(),
    ...timestamps,
  },
  (t) => [index('character_notes_member_chapter_idx').on(t.castMemberId, t.chapterNumber)],
)

export type CharacterNote = typeof characterNotes.$inferSelect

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

// --- Jobs ---------------------------------------------------------------------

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
      enum: [
        'scrape',
        'chunk',
        'castId',
        'vision',
        'narration',
        'castEnroll',
        'castResolve',
        'tts',
        'music',
        'clean',
        'video',
        'thumbnail',
        'panel_narration_refresh',
      ],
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

/**
 * A series job (plan 37 J1): the INTENT to take a chapter range through the pipeline. Per-chapter progress is never
 * stored here, it is derived from `chapters` + `jobs` (pipeline/seriesJobPlan.ts), so there is no second copy to drift.
 * One non-finished (planned|running|paused) job per series, enforced in repository/seriesJobs.ts.
 */
export const seriesJobs = sqliteTable(
  'series_jobs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    seriesSlug: text('series_slug')
      .notNull()
      .references(() => series.slug),
    fromChapter: integer('from_chapter').notNull(),
    // Null = every chapter registered.
    toChapter: integer('to_chapter'),
    // JSON int[]: chapters the user decided to skip (fillers), until the chapter-kind check exists.
    skipChapters: text('skip_chapters').notNull().default('[]'),
    state: text('state', { enum: ['planned', 'running', 'paused', 'done', 'failed'] })
      .notNull()
      .default('planned'),
    pausedReason: text('paused_reason'),
    // The agent harness that started it over MCP ("claude-code", "codex", "opencode"); null = the app, its model calls use the Settings slots.
    startedBy: text('started_by'),
    policy: text('policy').notNull().default('{}'),
    ...timestamps,
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (t) => [index('series_jobs_series_slug_idx').on(t.seriesSlug)],
)

export type SeriesJob = typeof seriesJobs.$inferSelect
export type NewSeriesJob = typeof seriesJobs.$inferInsert

/**
 * Sound laid over a chapter's timeline — SFX one-shots, an ambience or music
 * bed, an extra voice take. Positioned in ABSOLUTE chapter seconds rather than
 * pinned to a panel, so a sound is free to run across a cut; that is the whole
 * point of a layer, and panel-relative placement could not express it.
 *
 * `track` is only the row it draws on in the editor — the mix sums every layer
 * regardless. Trimming (an in/out point inside the source file) isn't modelled
 * yet: a layer plays its asset from the top for the asset's whole length.
 */
export const audioLayers = sqliteTable(
  'audio_layers',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    chapterId: integer('chapter_id')
      .notNull()
      .references(() => chapters.id),
    // The imported sound file. Registered in lifecycle.ts's orphan sweep —
    // without that, every SFX would be reclaimed on the next startup.
    assetId: text('asset_id')
      .notNull()
      .references(() => assets.id),
    /** Seconds from the chapter's start. */
    startSeconds: real('start_seconds').notNull().default(0),
    /** Linear multiplier, 1 = as recorded. */
    gain: real('gain').notNull().default(1),
    /** Editor row. Purely presentational. */
    track: integer('track').notNull().default(0),
    /** Probed once at import so the timeline can draw the clip without decoding it. */
    durationSeconds: real('duration_seconds'),
    /**
     * How much to play, from `source_offset`. null = the whole file. A cue is
     * almost never a file's length — a three-minute bed under forty seconds of
     * tension stops when the tension does. audioMix.ts owns both backends.
     */
    clipSeconds: real('clip_seconds'),
    /** In-point: music is cued past its lead-in (`music_analysis.lead_in_seconds`). */
    sourceOffsetSeconds: real('source_offset_seconds').notNull().default(0),
    /**
     * Region to repeat when the cue outlasts the file; null = play once. A
     * length rather than a flag because a loop seams on MUSIC: it ends at
     * `duration - tail`, so playback never has to consult the analysis.
     */
    loopSeconds: real('loop_seconds'),
    /** Fade in AND out, in seconds. 0 = hard in/out, which is right for an SFX hit. */
    fadeSeconds: real('fade_seconds').notNull().default(0),
    /**
     * The mood the scorer placed this bed for; null when a person dropped it.
     * That split is what makes re-scoring safe — it replaces every row with an
     * emotion and never touches a hand-placed sound. It is also where the tag
     * model will write, with every editor edit still applying to its rows.
     */
    musicEmotion: text('music_emotion'),
    label: text('label'),
    ...timestamps,
  },
  (t) => [index('audio_layers_chapter_id_idx').on(t.chapterId)],
)

export type AudioLayer = typeof audioLayers.$inferSelect
export type NewAudioLayer = typeof audioLayers.$inferInsert

/**
 * The music library: which imported file scores which emotion.
 *
 * One row per (file, emotion), so a track can serve two moods and an emotion
 * can have several tracks — the scorer rotates between them rather than
 * repeating one bed all chapter. The emotion strings are narration's canonical
 * set (`EMOTIONS` in features/narration/pacing.config.ts); this table stores
 * text because shared/ may not import a feature.
 *
 * Tagging is the ONLY thing that makes a file music — an imported sound with no
 * row here is an SFX the user places by hand, and is never auto-placed.
 */
export const musicTracks = sqliteTable(
  'music_tracks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    assetId: text('asset_id')
      .notNull()
      .references(() => assets.id),
    emotion: text('emotion').notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('music_tracks_asset_emotion_idx').on(t.assetId, t.emotion), index('music_tracks_emotion_idx').on(t.emotion)],
)

export type MusicTrack = typeof musicTracks.$inferSelect
export type NewMusicTrack = typeof musicTracks.$inferInsert

/**
 * What one ffmpeg pass measured about a music file. DERIVED, not a reference:
 * deliberately absent from `assetUsage.ts` and the sweep (it says nothing about
 * whether anything USES the asset), and dropped when the asset is deleted.
 *
 * Per asset, not per tag — one file tagged for two moods is measured once. No
 * content hash: an asset's bytes never change, so assetId + analyzerVersion is
 * enough to know a row is current.
 */
export const musicAnalysis = sqliteTable('music_analysis', {
  assetId: text('asset_id')
    .primaryKey()
    .references(() => assets.id),
  durationSeconds: real('duration_seconds'),
  /** EBU R128 integrated loudness. THE number bed gain is computed from. */
  loudnessLufs: real('loudness_lufs'),
  /** How much the track moves between quiet and loud (LU). */
  loudnessRange: real('loudness_range'),
  truePeakDb: real('true_peak_db'),
  rmsDb: real('rms_db'),
  peakDb: real('peak_db'),
  /** astats entropy — dense/noisy (near 1) vs sparse. */
  entropy: real('entropy'),
  /** Near-silence at the head (a cue starts here) and the tail (a loop seams here). */
  leadInSeconds: real('lead_in_seconds').notNull().default(0),
  tailSeconds: real('tail_seconds').notNull().default(0),
  /** 0-1, derived — see features/music/music.config.ts. */
  energy: real('energy'),
  /** From the bass (features/music/beats.ts). null = no steady pulse. */
  bpm: real('bpm'),
  /** JSON number[]: bass onsets in seconds, where a cut lands on the beat. null = not measured. */
  beats: text('beats'),
  /** JSON `Drop[]` ({at, riseDb}), strongest first. null = not measured. */
  drops: text('drops'),
  analyzerVersion: integer('analyzer_version').notNull().default(1),
  ...timestamps,
})

export type MusicAnalysis = typeof musicAnalysis.$inferSelect
export type NewMusicAnalysis = typeof musicAnalysis.$inferInsert

// --- App settings ------------------------------------------------------------

/**
 * User-edited settings, one JSON value per key: `model.<slot>` and
 * `apiKey.<provider>` (see shared/settings). Key/value rather than columns
 * because the set of slots grows with the pipeline, and a new slot should not
 * need a migration. API keys are stored encrypted by safeStorage where the OS
 * offers it — the value records which.
 */
export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(current_timestamp)`),
})

export type AppSetting = typeof appSettings.$inferSelect

// --- Model-call ledger -------------------------------------------------------

/**
 * One row per model call, written by shared/llm/usageTracker.ts — the Usage
 * page reads nothing else. A ledger, so no FKs: deleting a chapter must not
 * erase what it cost. `(series_slug, chapter_number)` names a chapter as
 * uniquely as its id and still reads after the chapter is gone. Both are null
 * for a call made outside any usage scope.
 */
export const llmCalls = sqliteTable(
  'llm_calls',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** The caller's task label (`narrate`, `tag`, `thumbnail:hook`, …). */
    label: text('label').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    /** OpenRouter's serving host; null elsewhere. */
    servedBy: text('served_by'),
    seriesSlug: text('series_slug'),
    chapterNumber: integer('chapter_number'),
    stage: text('stage'),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cachedTokens: integer('cached_tokens').notNull().default(0),
    totalTokens: integer('total_tokens').notNull().default(0),
    /** Provider-reported USD: OpenRouter billed cost; OpenCode Go allowance consumed (+ balance charge). Never estimated. */
    costUsd: real('cost_usd'),
    latencyMs: integer('latency_ms').notNull().default(0),
    ok: integer('ok', { mode: 'boolean' }).notNull(),
    error: text('error'),
    ...timestamps,
  },
  (t) => [index('llm_calls_created_at_idx').on(t.createdAt), index('llm_calls_chapter_idx').on(t.seriesSlug, t.chapterNumber)],
)

export type LlmCall = typeof llmCalls.$inferSelect
export type NewLlmCall = typeof llmCalls.$inferInsert

// --- Analytics outbox ---------------------------------------------------------

/**
 * Queued events for `POST /v1/events` (features/account/telemetry.ts). The
 * `llm_calls` ledger above syncs separately, by an id watermark, instead of
 * being duplicated in here. Capped at the newest 10,000 rows by
 * `analyticsOutbox.enqueue` — an offline stretch degrades to losing the
 * oldest events, not an unbounded app.db.
 */
export const analyticsOutbox = sqliteTable(
  'analytics_outbox',
  {
    id: text('id').primaryKey(), // client-generated UUID; also the server's dedupe key
    name: text('name').notNull(),
    props: text('props'), // JSON, or null
    clientTs: integer('client_ts').notNull(),
  },
  (t) => [index('analytics_outbox_client_ts_idx').on(t.clientTs)],
)

export type AnalyticsOutboxRow = typeof analyticsOutbox.$inferSelect
export type NewAnalyticsOutboxRow = typeof analyticsOutbox.$inferInsert

// --- Connectors (plan 38) ----------------------------------------------------

/**
 * One authorised account on a social platform. Metadata only: tokens are
 * sealed in `app_settings` under `connectorCredential.<id>` (same BYOK secret
 * path as provider keys), never here, so listing connections can never leak a
 * credential. App credentials stay in `app_settings` under `connectorApp.<id>`.
 */
export const connections = sqliteTable('connections', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  connectorId: text('connector_id').notNull(),
  label: text('label').notNull(),
  remoteId: text('remote_id').notNull(),
  status: text('status', { enum: ['active', 'needs_reauth', 'disabled'] })
    .notNull()
    .default('active'),
  meta: text('meta').notNull().default('{}'),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(current_timestamp)`),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(current_timestamp)`),
})

export type Connection = typeof connections.$inferSelect
export type NewConnection = typeof connections.$inferInsert

/** One side effect of a write capability: the job record and the "already published" ledger. */
export const publications = sqliteTable(
  'publications',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    connectionId: integer('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    capability: text('capability').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    input: text('input').notNull(), // JSON validated input
    status: text('status', { enum: ['running', 'done', 'failed'] })
      .notNull()
      .default('running'),
    result: text('result'), // JSON output once done
    remoteId: text('remote_id'),
    remoteUrl: text('remote_url'),
    progress: integer('progress'), // 0..100 for uploads
    error: text('error'),
    errorKind: text('error_kind'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(current_timestamp)`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (t) => [uniqueIndex('publications_idempotency_key_idx').on(t.idempotencyKey), index('publications_connection_idx').on(t.connectionId)],
)

export type Publication = typeof publications.$inferSelect
export type NewPublication = typeof publications.$inferInsert

// --- Publishing (YouTube page, plan 38/39) ------------------------------------

/**
 * Cached remote resources from a connector (YouTube videos/playlists), keyed by
 * connection + resource + remote id. Local DB, not renderer storage, so the
 * main process, queue worker and MCP tools share one copy and one TTL.
 */
export const connectorCache = sqliteTable(
  'connector_cache',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    connectionId: integer('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    connectorId: text('connector_id').notNull(),
    resource: text('resource').notNull(), // 'videos' | 'playlists'
    remoteId: text('remote_id').notNull(),
    data: text('data').notNull(), // JSON
    fetchedAt: text('fetched_at')
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (t) => [uniqueIndex('connector_cache_unique_idx').on(t.connectionId, t.resource, t.remoteId)],
)

/** Last successful/failed sync per connection + resource; drives stale-while-revalidate and backoff. */
export const connectorSyncs = sqliteTable(
  'connector_syncs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    connectionId: integer('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    resource: text('resource').notNull(),
    syncedAt: text('synced_at'),
    error: text('error'),
  },
  (t) => [uniqueIndex('connector_syncs_unique_idx').on(t.connectionId, t.resource)],
)

/** Series <-> YouTube playlist link. Names stay independent: playlist title is YouTube's, series title is ours. */
export const seriesPlaylists = sqliteTable(
  'series_playlists',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    seriesSlug: text('series_slug')
      .notNull()
      .references(() => series.slug, { onDelete: 'cascade' }),
    connectionId: integer('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    playlistId: text('playlist_id').notNull(),
    role: text('role'),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (t) => [uniqueIndex('series_playlists_unique_idx').on(t.seriesSlug, t.connectionId, t.playlistId)],
)

/** Series publishing defaults, one row per kind ('default' | chapter | range | recap | short). */
export const publishDefaults = sqliteTable(
  'publish_defaults',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    seriesSlug: text('series_slug')
      .notNull()
      .references(() => series.slug, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    titleTemplate: text('title_template'),
    descriptionTemplate: text('description_template'),
    tagsJson: text('tags_json'),
    categoryId: text('category_id'),
    visibility: text('visibility'),
    madeForKids: integer('made_for_kids', { mode: 'boolean' }),
    syntheticContent: integer('synthetic_content', { mode: 'boolean' }),
    playlistIdsJson: text('playlist_ids_json'),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (t) => [uniqueIndex('publish_defaults_unique_idx').on(t.seriesSlug, t.kind)],
)

export const UPLOAD_JOB_STATUSES = ['draft', 'queued', 'uploading', 'done', 'failed'] as const
export type UploadJobStatus = (typeof UPLOAD_JOB_STATUSES)[number]

/** One upload job: the composer draft, queue row and (once queued) worker state. */
export const uploadJobs = sqliteTable(
  'upload_jobs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    connectionId: integer('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    seriesSlug: text('series_slug').references(() => series.slug, { onDelete: 'set null' }),
    sourceKind: text('source_kind', { enum: ['chapter', 'range', 'recap', 'short'] }).notNull(),
    sourceId: text('source_id').notNull(),
    videoAssetId: text('video_asset_id').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    tagsJson: text('tags_json').notNull().default('[]'),
    visibility: text('visibility', { enum: ['private', 'unlisted', 'public'] })
      .notNull()
      .default('private'),
    scheduledAt: text('scheduled_at'),
    madeForKids: integer('made_for_kids', { mode: 'boolean' }).notNull().default(false),
    syntheticContent: integer('synthetic_content', { mode: 'boolean' }),
    categoryId: text('category_id'),
    playlistIdsJson: text('playlist_ids_json').notNull().default('[]'),
    /** Upload the timed SRT as a YouTube caption track after the video (chapter/range sources). */
    uploadCaptions: integer('upload_captions', { mode: 'boolean' }).notNull().default(false),
    status: text('status', { enum: UPLOAD_JOB_STATUSES }).notNull().default('draft'),
    stepsJson: text('steps_json').notNull().default('{}'),
    progress: integer('progress').notNull().default(0),
    remoteId: text('remote_id'),
    remoteUrl: text('remote_url'),
    error: text('error'),
    errorKind: text('error_kind'),
    idempotencyKey: text('idempotency_key').notNull(),
    publicationId: integer('publication_id').references(() => publications.id, { onDelete: 'set null' }),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(current_timestamp)`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (t) => [
    index('upload_jobs_connection_idx').on(t.connectionId),
    uniqueIndex('upload_jobs_idempotency_idx').on(t.idempotencyKey),
    index('upload_jobs_status_idx').on(t.status),
  ],
)

export type UploadJob = typeof uploadJobs.$inferSelect
export type NewUploadJob = typeof uploadJobs.$inferInsert
