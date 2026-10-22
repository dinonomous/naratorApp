import path from 'path'
import { createHash } from 'crypto'
import { getChapter } from '../db/repository/chapters'
import { listChapterImageStrips } from '../db/repository/chapterImages'
import type { Chapter } from '../db/schema'
import { resolvePath } from '../storage'
import { storageDirs } from '../storage/paths'
import { openLegacySource, openStripSource, type ChapterImageSource } from './chapterImage'

type ChapterImageMetadata = Pick<Chapter, 'id' | 'rawImageAssetId' | 'rawImageWidth' | 'rawImageHeight' | 'rawImageRevision'>

function chapterRow(chapter: ChapterImageMetadata | number) {
  return typeof chapter === 'number' ? getChapter(chapter) : chapter
}

export function hasChapterImage(chapter: ChapterImageMetadata | number): boolean {
  const row = chapterRow(chapter)
  return Boolean(row && (row.rawImageAssetId || row.rawImageRevision))
}

export function chapterImageIdentity(chapter: ChapterImageMetadata | number): string | null {
  const row = chapterRow(chapter)
  return row?.rawImageRevision ?? (row?.rawImageAssetId ? `legacy:${row.rawImageAssetId}` : null)
}

export function chapterImageCacheIdentity(chapter: ChapterImageMetadata | number | Pick<ChapterImageSource, 'revision'>): string | null {
  const revision = typeof chapter === 'object' && 'revision' in chapter ? chapter.revision : chapterImageIdentity(chapter)
  return revision ? createHash('sha256').update(revision).digest('hex') : null
}

export async function openChapterImage(chapterId: number): Promise<ChapterImageSource | null> {
  const row = getChapter(chapterId)
  if (!row || !hasChapterImage(row)) return null
  const revision = chapterImageIdentity(row)!
  if (row.rawImageRevision) {
    const strips = listChapterImageStrips(chapterId)
    for (const [index, strip] of strips.entries()) {
      if (strip.stripIndex !== index) throw new Error(`Chapter ${chapterId} has an invalid strip order`)
    }
    return openStripSource({
      width: row.rawImageWidth ?? 0,
      height: row.rawImageHeight ?? 0,
      revision,
      strips: strips.map((strip) => {
        const file = resolvePath(strip.assetId)
        if (!file) throw new Error(`Chapter ${chapterId} image strip asset is missing: ${strip.assetId}`)
        return { path: file, width: strip.width, height: strip.height, offsetY: strip.offsetY }
      }),
    })
  }
  const file = resolvePath(row.rawImageAssetId!)
  if (!file) throw new Error(`Chapter ${chapterId} image asset is missing`)
  return openLegacySource(file, revision, path.join(storageDirs().cache, 'chapter-bands'))
}
