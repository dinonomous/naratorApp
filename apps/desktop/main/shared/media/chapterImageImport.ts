import fsp from 'fs/promises'
import type { Chapter } from '../db/schema'
import { commitChapterImageImport, type ChapterImportValues, type PublishedChapterImage } from '../db/repository/chapterImages'
import { listAssetUsage } from '../db/repository/assetUsage'
import { getChapterByNumber } from '../db/repository/chapters'
import { deleteAsset, importFile } from '../storage'
import { detachAsset } from '../storage/lifecycle'
import { panelAudioFiles, storageDirs } from '../storage/paths'
import { prepareChapterStrips, type PreparedChapterImage } from './chapterImagePrepare'
import { chapterImageIdentity } from './chapterImageSource'

let importGate: (values: Pick<ChapterImportValues, 'seriesSlug' | 'chapterNumber'>) => void = () => {}

export function setChapterImageImportGate(gate: typeof importGate): void {
  importGate = gate
}

export async function importChapterImages(values: ChapterImportValues, files: readonly string[], signal?: AbortSignal): Promise<Chapter> {
  importGate(values)
  const old = getChapterByNumber(values.seriesSlug, values.chapterNumber)
  const expected = { chapterId: old?.id ?? null, revision: old ? chapterImageIdentity(old) : null }
  let prepared: PreparedChapterImage | undefined
  const stagedIds: string[] = []
  let published = false
  try {
    prepared = await prepareChapterStrips(files, storageDirs().tmp, signal)
    const source: PublishedChapterImage = { width: prepared.width, height: prepared.height, revision: prepared.revision, strips: [] }
    for (const strip of prepared.strips) {
      signal?.throwIfAborted()
      const asset = await importFile(strip.path, 'generated')
      stagedIds.push(asset.id)
      source.strips.push({
        assetId: asset.id,
        stripIndex: strip.stripIndex,
        width: strip.width,
        height: strip.height,
        offsetY: strip.offsetY,
      })
    }
    for (const anim of prepared.animatedSources) {
      signal?.throwIfAborted()
      const asset = await importFile(anim.file, 'generated')
      stagedIds.push(asset.id)
      ;(source.animations ??= []).push({
        assetId: asset.id,
        top: anim.top,
        height: anim.height,
        frameCount: anim.frameCount,
        durationMs: anim.durationMs,
        stillFrame: anim.stillFrame,
      })
    }
    signal?.throwIfAborted()
    importGate(values)
    const result = commitChapterImageImport(values, source, expected)
    published = true
    // Cleanup is after commit: its failure must never roll back or delete the newly published source.
    try {
      const usage = listAssetUsage()
      for (const id of result.detachedAssetIds) {
        if (usage.has(id)) continue
        await detachAsset(id).catch((error) => console.warn(`[chapter import] could not clean detached asset ${id}:`, error))
      }
      for (const id of result.panelIds)
        for (const file of Object.values(panelAudioFiles(id))) await fsp.rm(file, { force: true }).catch(() => {})
    } catch (error) {
      console.warn('[chapter import] source published; deferred cleanup failed:', error)
    }
    return result.chapter
  } finally {
    if (!published) {
      for (const id of stagedIds)
        await deleteAsset(id).catch((error) => console.warn(`[chapter import] could not clean staged asset ${id}:`, error))
    }
    await prepared?.cleanup().catch((error) => console.warn('[chapter import] could not clean prepared strips:', error))
  }
}
