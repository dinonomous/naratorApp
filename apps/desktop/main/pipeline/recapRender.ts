import fsp from 'fs/promises'
import { TRPCError } from '@trpc/server'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as seriesRepo from '~/shared/db/repository/series'
import { isCancelled } from '~/shared/cancel'
import { probeDuration } from '~/shared/media/ffmpeg'
import { resolvePath, tmpFile } from '~/shared/storage'
import { replaceAsset } from '~/shared/storage/lifecycle'
import { mediaUrlOrNull } from '~/shared/storage/server'
import { concatCopy } from '~/features/video/videoConcat'
import { recapKey, recapLengthProblem } from '~/features/video/recapPlan'
import { createRenderLock } from './renderLock'

/**
 * The series' full recap: every chapter video, in order, stream-copied into one file. Built only when asked (the
 * Videos tab's Render button), never as a side effect of a chapter render. Orchestration, so it lives in pipeline/
 * beside rangeRender.ts, which it mirrors: `fullRecapStatus` is 'rendering' while it runs, and startup reclaims one
 * a quit cut off (repository/series.ts).
 */

const lock = createRenderLock('The full recap')

function renderedChapters(slug: string) {
  return chaptersRepo
    .listChaptersBySeries(slug)
    .flatMap((c) => (c.videoAssetId ? [{ chapterNumber: c.chapterNumber, videoAssetId: c.videoAssetId }] : []))
}

/** What the Videos tab shows: the state, the player's file, and whether the chapter videos moved on since. */
export function recapStatus(slug: string) {
  const s = seriesRepo.getSeries(slug)
  if (!s) throw new TRPCError({ code: 'NOT_FOUND', message: `Series ${slug} not found` })
  const chapters = renderedChapters(slug)
  return {
    status: s.fullRecapStatus,
    rendered: chapters.length,
    url: mediaUrlOrNull(s.fullRecapAssetId),
    stale: chapters.length > 0 && s.fullRecapKey !== recapKey(chapters),
  }
}

export const cancelFullRecap = (slug: string): boolean => lock.cancel(slug)

export async function renderFullRecap(slug: string): Promise<void> {
  const before = seriesRepo.getSeries(slug)
  if (!before) throw new TRPCError({ code: 'NOT_FOUND', message: `Series ${slug} not found` })
  const chapters = renderedChapters(slug)
  if (chapters.length === 0) throw new TRPCError({ code: 'BAD_REQUEST', message: 'No chapter has a rendered video yet.' })
  const paths = chapters.map((c) => {
    const p = resolvePath(c.videoAssetId)
    if (!p) throw new TRPCError({ code: 'NOT_FOUND', message: `Video file missing for chapter ${c.chapterNumber}` })
    return p
  })

  const signal = lock.start(slug)
  const settled = before.fullRecapAssetId ? 'complete' : 'idle'
  seriesRepo.updateSeries(slug, { fullRecapStatus: 'rendering' })
  const tmpPath = tmpFile('.mp4')
  const started = Date.now()
  try {
    await concatCopy(paths, tmpPath, signal)
    // Look at what was made before it replaces a good recap: a copy-join that lost a chapter is minutes off.
    const inputs = await Promise.all(paths.map((p) => probeDuration(p, signal)))
    const problem = recapLengthProblem(
      await probeDuration(tmpPath, signal),
      inputs.map((d) => d ?? 0),
    )
    if (problem) throw new Error(`Full recap was not saved: ${problem}.`)
    await replaceAsset(before.fullRecapAssetId, tmpPath, (assetId) => {
      seriesRepo.updateSeries(slug, { fullRecapAssetId: assetId, fullRecapStatus: 'complete', fullRecapKey: recapKey(chapters) })
    })
    console.log(`[fullRecap] ${slug}: ${chapters.length} chapters joined in ${((Date.now() - started) / 1000).toFixed(1)}s`)
  } catch (err) {
    // A Stop is not a failure: the previous recap, if any, is still there.
    seriesRepo.updateSeries(slug, { fullRecapStatus: isCancelled(err) ? settled : 'failed' })
    if (!isCancelled(err)) console.warn(`[fullRecap] ${slug}: failed:`, err)
    throw err
  } finally {
    lock.end(slug)
    await fsp.rm(tmpPath, { force: true }).catch(() => {})
  }
}
