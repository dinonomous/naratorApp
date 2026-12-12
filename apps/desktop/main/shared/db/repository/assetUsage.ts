import { eq } from 'drizzle-orm'
import { getDb } from '../connection'
import { audioLayers, castMemberRefs, castMembers, chapterRanges, chapters, musicTracks, series, shorts } from '../schema'
import { chapterAnimations, chapterImageStrips } from '../schema'
import { watermarkImageAssetId } from './appSettings'

/**
 * Who points at an asset, and from where.
 *
 * The asset manager needs "which chapter does this belong to" for every stored
 * file, and there is deliberately no `assets.chapterId` column to answer it:
 * ownership already lives in the owning rows (`chapters.videoAssetId`,
 * `audio_layers.assetId`, …), and a second copy on `assets` would be a source
 * of truth that drifts. This module derives the answer instead — the same set
 * of columns `sweepOrphanedAssets()` reads, which is what keeps "the sweep
 * thinks it's garbage" and "the UI says it's unused" from ever disagreeing.
 *
 * One statement per owning table, not one per asset.
 */
export type AssetRole =
  | 'chapter-video'
  | 'chapter-raw-image'
  | 'series-thumbnail'
  | 'series-cover'
  | 'series-end-credits'
  | 'range-video'
  | 'range-thumbnail'
  | 'range-intro'
  | 'short-video'
  | 'short-voice-only'
  | 'short-music'
  | 'cast-reference'
  | 'audio-layer'
  | 'music-track'
  | 'watermark'
  | 'series-full-recap'

export interface AssetUse {
  role: AssetRole
  /** Human label for the badge, e.g. "Chapter 5 video". */
  label: string
  seriesSlug?: string
  chapterId?: number
  chapterNumber?: number
}

function push(map: Map<string, AssetUse[]>, assetId: string | null, use: AssetUse): void {
  if (!assetId) return
  const list = map.get(assetId)
  if (list) list.push(use)
  else map.set(assetId, [use])
}

export function listAssetUsage(): Map<string, AssetUse[]> {
  const db = getDb()
  const uses = new Map<string, AssetUse[]>()
  push(uses, watermarkImageAssetId(), { role: 'watermark', label: 'Video watermark' })

  for (const row of db
    .select({
      id: chapters.id,
      number: chapters.chapterNumber,
      slug: chapters.seriesSlug,
      video: chapters.videoAssetId,
      raw: chapters.rawImageAssetId,
    })
    .from(chapters)
    .all()) {
    const common = { seriesSlug: row.slug, chapterId: row.id, chapterNumber: row.number }
    push(uses, row.video, { role: 'chapter-video', label: `Chapter ${row.number} video`, ...common })
    push(uses, row.raw, { role: 'chapter-raw-image', label: `Chapter ${row.number} raw image`, ...common })
  }

  for (const row of db
    .select({
      assetId: chapterImageStrips.assetId,
      number: chapters.chapterNumber,
      slug: chapters.seriesSlug,
      chapterId: chapters.id,
      index: chapterImageStrips.stripIndex,
    })
    .from(chapterImageStrips)
    .innerJoin(chapters, eq(chapters.id, chapterImageStrips.chapterId))
    .all()) {
    push(uses, row.assetId, {
      role: 'chapter-raw-image',
      label: `Chapter ${row.number} image strip ${row.index + 1}`,
      seriesSlug: row.slug,
      chapterId: row.chapterId,
      chapterNumber: row.number,
    })
  }

  for (const row of db
    .select({ assetId: chapterAnimations.assetId, number: chapters.chapterNumber, slug: chapters.seriesSlug, chapterId: chapters.id })
    .from(chapterAnimations)
    .innerJoin(chapters, eq(chapters.id, chapterAnimations.chapterId))
    .all()) {
    push(uses, row.assetId, {
      role: 'chapter-raw-image',
      label: `Chapter ${row.number} animation`,
      seriesSlug: row.slug,
      chapterId: row.chapterId,
      chapterNumber: row.number,
    })
  }

  for (const row of db
    .select({
      slug: series.slug,
      thumb: series.thumbnailAssetId,
      cover: series.coverAssetId,
      outro: series.endCreditsAssetId,
      recap: series.fullRecapAssetId,
    })
    .from(series)
    .all()) {
    push(uses, row.thumb, { role: 'series-thumbnail', label: 'Series thumbnail', seriesSlug: row.slug })
    push(uses, row.cover, { role: 'series-cover', label: 'Source cover', seriesSlug: row.slug })
    push(uses, row.outro, { role: 'series-end-credits', label: 'End credits', seriesSlug: row.slug })
    push(uses, row.recap, { role: 'series-full-recap', label: 'Full recap', seriesSlug: row.slug })
  }

  for (const row of db
    .select({
      slug: chapterRanges.seriesSlug,
      label: chapterRanges.label,
      video: chapterRanges.videoAssetId,
      thumb: chapterRanges.thumbnailAssetId,
      intro: chapterRanges.introAssetId,
    })
    .from(chapterRanges)
    .all()) {
    const name = row.label || 'Range'
    push(uses, row.video, { role: 'range-video', label: `${name} video`, seriesSlug: row.slug })
    push(uses, row.thumb, { role: 'range-thumbnail', label: `${name} thumbnail`, seriesSlug: row.slug })
    push(uses, row.intro, { role: 'range-intro', label: `${name} intro`, seriesSlug: row.slug })
  }

  for (const row of db
    .select({
      slug: shorts.seriesSlug,
      title: shorts.title,
      video: shorts.videoAssetId,
      voice: shorts.voiceOnlyAssetId,
      music: shorts.musicAssetId,
    })
    .from(shorts)
    .all()) {
    const name = row.title || 'Short'
    push(uses, row.video, { role: 'short-video', label: `${name} video`, seriesSlug: row.slug })
    push(uses, row.voice, { role: 'short-voice-only', label: `${name} voice only`, seriesSlug: row.slug })
    push(uses, row.music, { role: 'short-music', label: `${name} music`, seriesSlug: row.slug })
  }

  for (const row of db
    .select({ asset: castMemberRefs.assetId, name: castMembers.name, slug: castMembers.seriesSlug })
    .from(castMemberRefs)
    .innerJoin(castMembers, eq(castMembers.id, castMemberRefs.castMemberId))
    .all()) {
    push(uses, row.asset, { role: 'cast-reference', label: `${row.name} reference`, seriesSlug: row.slug })
  }

  for (const row of db
    .select({
      asset: audioLayers.assetId,
      label: audioLayers.label,
      chapterId: chapters.id,
      number: chapters.chapterNumber,
      slug: chapters.seriesSlug,
    })
    .from(audioLayers)
    .innerJoin(chapters, eq(chapters.id, audioLayers.chapterId))
    .all()) {
    push(uses, row.asset, {
      role: 'audio-layer',
      label: `Sound on chapter ${row.number}`,
      seriesSlug: row.slug,
      chapterId: row.chapterId,
      chapterNumber: row.number,
    })
  }

  // A tagged track is a reference even when no chapter has been scored with it
  // yet: that is the whole point of the music library.
  for (const row of db.select({ asset: musicTracks.assetId, emotion: musicTracks.emotion }).from(musicTracks).all()) {
    push(uses, row.asset, { role: 'music-track', label: `Music — ${row.emotion}` })
  }

  return uses
}
