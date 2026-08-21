import fsp from 'fs/promises'
import { config, videoConfig } from '~/core/config'
import * as artifactsRepo from '~/shared/db/repository/artifacts'
import * as audioResultsRepo from '~/shared/db/repository/audioResults'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as panelsRepo from '~/shared/db/repository/panels'
import { normalizeEmotion } from '~/features/narration/narrationGuard'
import { resolvePath, tmpFile } from '~/shared/storage'
import { replaceAsset } from '~/shared/storage/lifecycle'
import { getTransition, type TrimBbox } from './kenBurnsGeometry'
import { panelCropFile } from '~/shared/media/panelImage'
import { ensurePanelAudio } from '~/features/tts/ttsSynth'
import { ffmpegConcat, rebuildFullRecapVideo, renderPanelClip } from './videoRender'
import type { StageRunContext } from '~/pipeline/types'
import type { Panel } from '~/shared/db/schema'

/**
 * Ported from `app/nodes/video.py::video_node` + `app/services/video_service.py::stitch_video`.
 * Python threads image/audio paths through in-memory graph state built by
 * earlier nodes; here every input is read straight from its own repository
 * (panels/narration_results/audio_results), same pattern as every other
 * stage in this port.
 */

/** Ported from `_emotion_for_ken_burns` — Ken Burns zoom table only knows tension/sadness/hype/neutral. */
function emotionForKenBurns(emotion: string): string {
  const e = normalizeEmotion(emotion)
  return e === 'humor' ? 'neutral' : e
}

function parseTrimBbox(json: string | null): TrimBbox | null {
  if (!json) return null
  try {
    const arr = JSON.parse(json)
    if (Array.isArray(arr) && arr.length === 4) {
      return { x1: arr[0], y1: arr[1], x2: arr[2], y2: arr[3] }
    }
  } catch {
    // malformed — treat as absent, matching Python's silent `except: pass` in the same spot
  }
  return null
}

/** Runs `worker` over `items` with at most `limit` concurrent in flight. */
async function runWithConcurrencyLimit<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0
  async function runner(): Promise<void> {
    while (next < items.length) {
      const i = next++
      await worker(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, () => runner()))
}

interface ValidPanel {
  panel: Panel
  audioPath: string
  audioDurationSeconds: number
  pause: number
  emotion: string
  trimBbox: TrimBbox | null
}

/**
 * Async because panel audio is scratch: after a restart the wavs are gone and
 * `ensurePanelAudio` re-synthesizes them here (everything it needs is in
 * `narration_results`). Panel images aren't collected at all — each clip cuts
 * its own crop at render time, so a 200-panel chapter never has 200 PNGs on
 * disk at once.
 */
async function collectValidPanels(chapterId: number, signal?: AbortSignal): Promise<ValidPanel[]> {
  const panels = panelsRepo.listPanelsByChapter(chapterId).sort((a, b) => a.panelIndex - b.panelIndex)

  // Recovery stays sequential on purpose. Pre-queueing every panel with
  // `Promise.all` was measured to be no faster — ONNX Runtime already
  // saturates the CPU on a single synthesis, so the 4 Kokoro workers just
  // contend — and it broke cancellation: every task cleared its `checkCancelled`
  // before being queued, so Stop couldn't interrupt the backlog (measured: 14
  // more panels synthesized after clicking Stop). One at a time, `signal` is
  // checked before each.
  const valid: ValidPanel[] = []
  for (const panel of panels) {
    const narrationResult = narrationResultsRepo.getLatestNarrationResult(panel.id)
    if (!narrationResult) {
      console.warn(`[video] Skipping panel ${panel.panelIndex}: no narration result`)
      continue
    }
    // Empty narration means the narration stage already judged this panel a
    // hold-frame/duplicate/no-new-beat (see CHANNEL_DNA_CORE's PANEL SKIP
    // rule) — cutting it here instead of holding on a silent clip is what
    // "skip filler in the video too" means: if it didn't earn a line, it
    // doesn't earn its own few seconds of screen time either. Checked before
    // `ensurePanelAudio` so a panel that's getting cut doesn't pay for a
    // wasted re-synthesis first.
    if (!narrationResult.text.trim()) {
      continue
    }
    // Replaces the old "no image found" skip: with no stored crop, an
    // unusable panel is one with no bbox to cut. Caught here rather than in
    // the render worker, where it would fail (and retry) the whole stitch.
    if (panel.bboxX1 === null || panel.bboxY1 === null || panel.bboxX2 === null || panel.bboxY2 === null) {
      console.warn(`[video] Skipping panel ${panel.panelIndex}: no bbox`)
      continue
    }
    const audioPath = await ensurePanelAudio(panel.id, signal)
    if (!audioPath) {
      console.warn(`[video] Skipping panel ${panel.panelIndex}: audio synthesis unavailable`)
      continue
    }
    // Read the row *after* ensuring the wav — a re-synthesis rewrites it.
    const audio = audioResultsRepo.getLatestAudioResult(panel.id)
    if (!audio) {
      console.warn(`[video] Skipping panel ${panel.panelIndex}: no audio result`)
      continue
    }

    valid.push({
      panel,
      audioPath,
      audioDurationSeconds: audio.durationSeconds ?? 0,
      pause: audio.appliedPause ?? 0,
      emotion: emotionForKenBurns(narrationResult.emotion),
      trimBbox: parseTrimBbox(panel.trimBbox),
    })
  }

  return valid
}

async function renderChapterVideo(
  valid: ValidPanel[],
  outputPath: string,
  onProgress?: (current: number, total: number) => void,
): Promise<void> {
  const clipPaths: string[] = new Array(valid.length)
  let completed = 0
  try {
    await runWithConcurrencyLimit(valid, videoConfig.parallelRenders, async (vp, i) => {
      const clipPath = tmpFile('.mp4')
      clipPaths[i] = clipPath

      const direction: 'left-right' | 'right-left' = i % 2 === 0 ? 'left-right' : 'right-left'
      const zoomDirection: 'in' | 'out' = vp.emotion === 'sadness' ? 'out' : 'in'
      const audioFadeInS = i === 0 ? 0.06 : 0
      const audioFadeOutS = i === valid.length - 1 ? 0.08 : 0
      const crossfadeDur = i === 0 ? 0 : getTransition(vp.emotion)

      const imagePath = await panelCropFile(vp.panel)
      if (!imagePath) throw new Error(`Panel ${vp.panel.panelIndex}: could not crop from the raw image`)

      try {
        await renderPanelClip({
          imagePath,
          audioPath: vp.audioPath,
          audioDurationSeconds: vp.audioDurationSeconds,
          direction,
          pause: vp.pause,
          zoomDirection,
          emotion: vp.emotion,
          audioFadeInS,
          audioFadeOutS,
          trimBbox: vp.trimBbox,
          crossfadeDur,
          outputPath: clipPath,
        })
      } finally {
        await fsp.rm(imagePath, { force: true }).catch(() => {})
      }

      completed++
      onProgress?.(completed, valid.length)
    })

    await ffmpegConcat(clipPaths, outputPath)
  } finally {
    for (const p of clipPaths) {
      if (p) await fsp.rm(p, { force: true }).catch(() => {})
    }
  }
}

export async function videoStage(ctx: StageRunContext): Promise<void> {
  const valid = await collectValidPanels(ctx.chapterId, ctx.signal)
  if (valid.length === 0) return
  if (ctx.signal.aborted) throw new Error('cancelled')

  ctx.onProgress?.(0, valid.length, `0/${valid.length} clips`)

  let succeeded = false
  for (let attempt = 1; attempt <= config.pipelineMaxRetries; attempt++) {
    if (ctx.signal.aborted) throw new Error('cancelled')
    const tmpChapterVideo = tmpFile('.mp4')
    try {
      await renderChapterVideo(valid, tmpChapterVideo, (current, total) => {
        ctx.onProgress?.(current, total, `${current}/${total} clips`)
      })

      const oldVideoAssetId = chaptersRepo.getChapter(ctx.chapterId)?.videoAssetId
      await replaceAsset(oldVideoAssetId, tmpChapterVideo, (newAssetId) => {
        artifactsRepo.deleteByEntityAndRole('chapter', String(ctx.chapterId), 'chapter_video')
        artifactsRepo.recordChapterVideo(ctx.chapterId, newAssetId)
      })
      succeeded = true
      break
    } catch (err) {
      if (err instanceof Error && err.message === 'cancelled') throw err
      if (attempt === config.pipelineMaxRetries) {
        console.warn(`[video] Failed to stitch video after ${attempt} attempts:`, err)
      } else {
        console.warn(`[video] Retry video stitch (${attempt}/${config.pipelineMaxRetries}):`, err)
      }
    } finally {
      await fsp.rm(tmpChapterVideo, { force: true }).catch(() => {})
    }
  }

  if (!succeeded) return
  await rebuildFullRecap(ctx.seriesSlug)
}

/**
 * Ported from `full_recap_concat.py::rebuild_full_recap`. Python globs
 * `chapter_*_recap.mp4` files off disk; here the equivalent listing is the
 * `chapters` table's `videoAssetId` column (already ordered by chapter
 * number), which is exactly the same "every chapter that currently has a
 * rendered video" set.
 */
export async function rebuildFullRecap(seriesSlug: string): Promise<void> {
  const chaptersWithVideo = chaptersRepo
    .listChaptersBySeries(seriesSlug)
    .filter((c) => c.videoAssetId)
    .sort((a, b) => a.chapterNumber - b.chapterNumber)
  if (chaptersWithVideo.length === 0) return

  const paths = chaptersWithVideo
    .map((c) => resolvePath(c.videoAssetId!))
    .filter((p): p is string => !!p)
  if (paths.length === 0) return

  const tmpPath = tmpFile('.mp4')
  try {
    await rebuildFullRecapVideo(paths, tmpPath)

    const oldFullRecap = artifactsRepo.getLatestArtifact('series', seriesSlug, 'full_recap')
    await replaceAsset(oldFullRecap?.assetId, tmpPath, (newAssetId) => {
      artifactsRepo.deleteByEntityAndRole('series', seriesSlug, 'full_recap')
      artifactsRepo.recordFullRecap(seriesSlug, newAssetId)
    })
  } finally {
    await fsp.rm(tmpPath, { force: true }).catch(() => {})
  }
}
