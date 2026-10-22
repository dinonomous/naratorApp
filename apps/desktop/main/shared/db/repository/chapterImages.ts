import { and, eq, inArray, ne, or, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import {
  chapters,
  chapterImageStrips,
  panels,
  scenes,
  panelFaces,
  faceGroups,
  visionResults,
  narrationResults,
  audioResults,
  chapterSummaries,
  chapterTags,
  audioLayers,
  artifacts,
  chapterRanges,
  jobs,
  type ChapterImageStrip,
  type Chapter,
  type NewChapter,
} from '../schema'
import { clearStoryState } from './storyState'

export interface PublishedChapterImage {
  width: number
  height: number
  revision: string
  strips: Array<{ assetId: string; stripIndex: number; width: number; height: number; offsetY: number }>
}

export function listChapterImageStrips(chapterId: number): ChapterImageStrip[] {
  return getDb()
    .select()
    .from(chapterImageStrips)
    .where(eq(chapterImageStrips.chapterId, chapterId))
    .orderBy(chapterImageStrips.stripIndex)
    .all()
}

export function listChapterImageStripsByChapterIds(chapterIds: number[]): ChapterImageStrip[] {
  return chapterIds.length
    ? getDb()
        .select()
        .from(chapterImageStrips)
        .where(inArray(chapterImageStrips.chapterId, chapterIds))
        .orderBy(chapterImageStrips.chapterId, chapterImageStrips.stripIndex)
        .all()
    : []
}

export function deleteChapterImageStrips(chapterId: number): string[] {
  return getDb()
    .delete(chapterImageStrips)
    .where(eq(chapterImageStrips.chapterId, chapterId))
    .returning({ assetId: chapterImageStrips.assetId })
    .all()
    .map((r) => r.assetId)
}

export function publishChapterImageSource(chapterId: number, source: PublishedChapterImage): string[] {
  if (!Number.isSafeInteger(source.width) || source.width < 1 || source.width > 800 || !source.revision || !source.strips.length) {
    throw new Error('Invalid chapter image source')
  }
  let offsetY = 0
  for (const [index, strip] of source.strips.entries()) {
    if (
      !strip.assetId ||
      strip.stripIndex !== index ||
      strip.offsetY !== offsetY ||
      strip.width !== source.width ||
      !Number.isSafeInteger(strip.height) ||
      strip.height < 1 ||
      strip.height > 8000
    )
      throw new Error('Invalid chapter image strip layout')
    offsetY += strip.height
  }
  if (!Number.isSafeInteger(source.height) || source.height !== offsetY) throw new Error('Invalid chapter image height')
  return getDb().transaction((db) => {
    const old = db.select().from(chapters).where(eq(chapters.id, chapterId)).get()
    if (!old) throw new Error(`Chapter ${chapterId} not found`)
    if (old.rawImageRevision === source.revision) throw new Error('A replacement chapter image needs a new source revision')
    const former = db
      .delete(chapterImageStrips)
      .where(eq(chapterImageStrips.chapterId, chapterId))
      .returning({ assetId: chapterImageStrips.assetId })
      .all()
      .map((r) => r.assetId)
    if (old.rawImageAssetId) former.push(old.rawImageAssetId)
    db.insert(chapterImageStrips)
      .values(source.strips.map((strip) => ({ ...strip, chapterId })))
      .run()
    db.update(chapters)
      .set({
        rawImageAssetId: null,
        rawImageWidth: source.width,
        rawImageHeight: source.height,
        rawImageRevision: source.revision,
        updatedAt: sql`(current_timestamp)`,
      })
      .where(eq(chapters.id, chapterId))
      .run()
    return [...new Set(former)]
  })
}

export type ChapterImportValues = Pick<NewChapter, 'seriesSlug' | 'chapterNumber' | 'sourceUrl'>

/** Source publication and invalidation are one synchronous transaction; no file cleanup may run inside it. */
export function commitChapterImageImport(
  values: ChapterImportValues,
  source: PublishedChapterImage,
  expected: { chapterId: number | null; revision: string | null },
): {
  chapter: Chapter
  detachedAssetIds: string[]
  panelIds: number[]
} {
  return getDb().transaction(
    (db) => {
      const old = db
        .select()
        .from(chapters)
        .where(and(eq(chapters.seriesSlug, values.seriesSlug), eq(chapters.chapterNumber, values.chapterNumber)))
        .get()
      const revision = old?.rawImageRevision ?? (old?.rawImageAssetId ? `legacy:${old.rawImageAssetId}` : null)
      if ((old?.id ?? null) !== expected.chapterId || revision !== expected.revision)
        throw new Error('Chapter image changed during import; retry the import')
      const chapter = old ?? db.insert(chapters).values(values).returning().get()
      const panelIds = db
        .select({ id: panels.id })
        .from(panels)
        .where(eq(panels.chapterId, chapter.id))
        .all()
        .map((p) => p.id)
      const owners = [
        and(eq(jobs.entityType, 'chapter'), eq(jobs.entityId, String(chapter.id))),
        and(eq(jobs.entityType, 'series'), eq(jobs.entityId, chapter.seriesSlug), ne(jobs.type, 'scrape')),
      ]
      if (panelIds.length) owners.push(and(eq(jobs.entityType, 'panel'), inArray(jobs.entityId, panelIds.map(String))))
      if (
        db
          .select({ id: jobs.id })
          .from(jobs)
          .where(and(eq(jobs.status, 'running'), or(...owners)))
          .get()
      ) {
        throw new Error('Cannot replace chapter images while a chapter, panel, or series job is running')
      }
      const memberRanges = db
        .select()
        .from(chapterRanges)
        .where(eq(chapterRanges.seriesSlug, chapter.seriesSlug))
        .all()
        .filter((range) => (JSON.parse(range.chapterIdsJson) as number[]).includes(chapter.id))
      if (memberRanges.some((range) => range.status === 'rendering'))
        throw new Error('Cannot replace chapter images while a containing range is rendering')
      const detachedAssetIds: string[] = []
      if (old) {
        if (old.videoAssetId) detachedAssetIds.push(old.videoAssetId)
        if (panelIds.length) {
          db.delete(audioResults).where(inArray(audioResults.panelId, panelIds)).run()
          db.delete(narrationResults).where(inArray(narrationResults.panelId, panelIds)).run()
          db.delete(visionResults).where(inArray(visionResults.panelId, panelIds)).run()
          db.delete(panelFaces).where(inArray(panelFaces.panelId, panelIds)).run()
          db.delete(jobs)
            .where(and(eq(jobs.entityType, 'panel'), inArray(jobs.entityId, panelIds.map(String))))
            .run()
        }
        db.delete(faceGroups).where(eq(faceGroups.chapterId, chapter.id)).run()
        db.delete(panels).where(eq(panels.chapterId, chapter.id)).run()
        db.delete(scenes).where(eq(scenes.chapterId, chapter.id)).run()
        db.delete(chapterSummaries).where(eq(chapterSummaries.chapterId, chapter.id)).run()
        db.delete(chapterTags).where(eq(chapterTags.chapterId, chapter.id)).run()
        detachedAssetIds.push(
          ...db
            .delete(audioLayers)
            .where(eq(audioLayers.chapterId, chapter.id))
            .returning({ id: audioLayers.assetId })
            .all()
            .map((r) => r.id),
        )
        // `totalSummary` and open hooks have no chapter provenance. Keeping them
        // would let a replacement chapter leak old plot facts into later runs.
        // Resetting this derived cache is the only correct choice until it can
        // be rebuilt incrementally from versioned chapter summaries.
        clearStoryState(chapter.seriesSlug)
        const oldJobs = db
          .select({ type: jobs.type })
          .from(jobs)
          .where(and(eq(jobs.entityType, 'chapter'), eq(jobs.entityId, String(chapter.id))))
          .all()
        for (const type of new Set(oldJobs.map((job) => job.type)))
          db.insert(jobs)
            .values({ type, entityType: 'chapter', entityId: String(chapter.id) })
            .run()
      }
      detachedAssetIds.push(
        ...db
          .delete(artifacts)
          .where(
            or(
              and(eq(artifacts.entityType, 'chapter'), eq(artifacts.entityId, String(chapter.id))),
              and(eq(artifacts.entityType, 'series'), eq(artifacts.entityId, chapter.seriesSlug), eq(artifacts.role, 'full_recap')),
            ),
          )
          .returning({ id: artifacts.assetId })
          .all()
          .map((r) => r.id),
      )
      for (const range of memberRanges) {
        if (range.videoAssetId) detachedAssetIds.push(range.videoAssetId)
        db.update(chapterRanges)
          .set({ videoAssetId: null, status: 'pending', updatedAt: sql`(current_timestamp)` })
          .where(eq(chapterRanges.id, range.id))
          .run()
      }
      db.update(chapters)
        .set({ ...values, videoAssetId: null, status: 'pending', panelCount: 0, updatedAt: sql`(current_timestamp)` })
        .where(eq(chapters.id, chapter.id))
        .run()
      detachedAssetIds.push(...publishChapterImageSource(chapter.id, source))
      return {
        chapter: db.select().from(chapters).where(eq(chapters.id, chapter.id)).get()!,
        detachedAssetIds: [...new Set(detachedAssetIds)],
        panelIds,
      }
    },
    { behavior: 'immediate' },
  )
}
