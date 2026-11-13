import fsp from 'fs/promises'
import { isCancelled } from '~/shared/cancel'
import { config } from '~/core/config'
import { performanceProfile } from '~/shared/settings/performance'
import * as seriesRepo from '~/shared/db/repository/series'
import * as audioResultsRepo from '~/shared/db/repository/audioResults'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as audioLayersRepo from '~/shared/db/repository/audioLayers'
import { resolvePath, tmpFile } from '~/shared/storage'
import { measureLoudness, voiceCorrection } from '~/shared/media/loudness'
import { replaceAsset } from '~/shared/storage/lifecycle'
import { planClips, type PlannedClip } from './clipPlan'
import { buildScene } from './scene'
import { cleanedPanelRawWithStatus } from '~/features/cleaning/clean'
import { ensurePanelAudioWithStatus } from '~/features/tts/ttsSynth'
import { reconcileDerivedCache } from '~/shared/storage/cache'
import { masterVideoAudio, mixAudioLayers, renderPanelClip } from './videoRender'
import { ffmpegConcat, rebuildFullRecapVideo } from './videoConcat'
import { appWatermark, prepareWatermark } from './watermarkRender'
import { watermarkKey } from './watermark'
import { mixFilterGraph, type AudioLayerClip } from './audioMix'
import type { StageRunContext } from '~/pipeline/types'
import type { Panel } from '~/shared/db/schema'

/**
 * Every input is read straight from its own repository
 * (panels/narration_results/audio_results), like every other stage.
 */

/** Runs `worker` over `items` with at most `limit` concurrent in flight. */
export async function runWithConcurrencyLimit<T>(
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
  clip: PlannedClip
}

/**
 * Async because panel audio is scratch: after a restart the wavs are gone and
 * `ensurePanelAudio` re-synthesizes them here (everything it needs is in
 * `narration_results`). Panel images aren't collected at all — each clip cuts
 * its own crop at render time, so a 200-panel chapter never has 200 PNGs on
 * disk at once.
 */
async function collectValidPanels(chapterId: number, signal?: AbortSignal): Promise<{ panels: ValidPanel[]; restoredAudio: number }> {
  const panels = panelsRepo.listPanelsByChapter(chapterId).sort((a, b) => a.panelIndex - b.panelIndex)

  // Two passes: gather what each panel actually has, then let clipPlan decide
  // which of them become clips and in what order — the same plan the editor's
  // program monitor draws from, so the preview can't disagree with the render.
  //
  // Recovery stays sequential on purpose. Pre-queueing every panel with
  // `Promise.all` was measured to be no faster — ONNX Runtime already
  // saturates the CPU on a single synthesis, so the 4 Kokoro workers just
  // contend — and it broke cancellation: every task cleared its `checkCancelled`
  // before being queued, so Stop couldn't interrupt the backlog (measured: 14
  // more panels synthesized after clicking Stop). One at a time, `signal` is
  // checked before each.
  const ready = new Map<
    number,
    { panel: Panel; audioPath: string; narration: string; emotion: string; duration: number | null; pause: number | null }
  >()
  let restoredAudio = 0
  for (const panel of panels) {
    const narrationResult = narrationResultsRepo.getLatestNarrationResult(panel.id, DEFAULT_LANGUAGE)
    if (!narrationResult) {
      console.warn(`[video] Skipping panel ${panel.panelIndex}: no narration result`)
      continue
    }
    // Empty narration means the narration stage already judged this panel a
    // hold-frame/duplicate/no-new-beat (see CHANNEL_DNA_CORE's PANEL SKIP
    // rule) — planClips drops it. Checked before `ensurePanelAudio` so a panel
    // that's getting cut doesn't pay for a wasted re-synthesis first.
    if (!narrationResult.text.trim()) continue
    // With no stored crop, an unusable panel is one with no bbox to cut.
    // Caught here rather than in the render worker, where it would fail (and
    // retry) the whole stitch.
    if (panel.bboxX1 === null || panel.bboxY1 === null || panel.bboxX2 === null || panel.bboxY2 === null) {
      console.warn(`[video] Skipping panel ${panel.panelIndex}: no bbox`)
      continue
    }
    const ensuredAudio = await ensurePanelAudioWithStatus(panel.id, signal)
    if (ensuredAudio.restored) restoredAudio++
    const audioPath = ensuredAudio.path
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

    ready.set(panel.id, {
      panel,
      audioPath,
      narration: narrationResult.text,
      emotion: narrationResult.emotion,
      duration: audio.durationSeconds ?? 0,
      pause: audio.appliedPause ?? 0,
    })
  }

  const { clips } = planClips(
    [...ready.values()].map((r) => ({
      panelId: r.panel.id,
      panelIndex: r.panel.panelIndex,
      narration: r.narration,
      emotion: r.emotion,
      audioDurationSeconds: r.duration,
      appliedPause: r.pause,
      hasBbox: true,
      effect: r.panel.videoEffect,
    })),
  )

  const valid: ValidPanel[] = clips.map((clip) => {
    const r = ready.get(clip.panelId)!
    return { panel: r.panel, audioPath: r.audioPath, clip }
  })

  return { panels: valid, restoredAudio }
}

/**
 * Mixes the chapter's audio layers into `videoPath`, in place.
 *
 * Runs once over the whole chapter rather than per clip, because a layer is
 * positioned in absolute chapter time and may sound across a cut — which the
 * per-clip renders, each its own ffmpeg invocation, cannot express. A layer
 * whose asset has gone missing is skipped rather than failing the render.
 *
 * A scored bed's gain was set against the REFERENCE narration level (music/measure.ts `bedGain`); here the
 * chapter's real narration is measured (the video holds only narration until this mix) and the beds are corrected
 * to it. A hand-placed sound keeps its gain: the person set it by ear against this very voice.
 */
async function applyAudioLayers(chapterId: number, videoPath: string, signal?: AbortSignal): Promise<void> {
  const rows = audioLayersRepo.listByChapter(chapterId)
  const resolved = rows
    .map((row) => ({ row, path: resolvePath(row.assetId) }))
    .filter((r): r is { row: (typeof rows)[number]; path: string } => {
      if (!r.path) console.warn(`[video] Skipping audio layer ${r.row.id}: asset ${r.row.assetId} is missing`)
      return !!r.path
    })
  if (resolved.length === 0) return

  const layers: AudioLayerClip[] = resolved.map(({ row }) => ({
    id: row.id,
    start: row.startSeconds,
    duration: row.durationSeconds,
    length: row.clipSeconds,
    offset: row.sourceOffsetSeconds,
    loopSeconds: row.loopSeconds,
    fade: row.fadeSeconds,
    gain: row.gain,
    track: row.track,
    label: row.label,
  }))
  if (rows.some((row) => row.musicEmotion !== null)) {
    const voice = await measureLoudness(videoPath, signal)
    const correction = voiceCorrection(voice)
    resolved.forEach(({ row }, i) => {
      if (row.musicEmotion !== null) layers[i].gain *= correction
    })
    console.info(`[video] narration measured ${voice.integratedLufs ?? '?'} LUFS; scored beds x${correction.toFixed(2)}`)
  }
  const graph = mixFilterGraph(layers)
  if (!graph) return

  const mixed = tmpFile('.mp4')
  try {
    await mixAudioLayers(
      videoPath,
      resolved.map((r) => r.path),
      graph,
      mixed,
      signal,
    )
    await fsp.rename(mixed, videoPath)
    console.info(`[video] mixed ${layers.length} audio layer(s) into the chapter`)
  } catch (err) {
    await fsp.rm(mixed, { force: true }).catch(() => {})
    throw err
  }
}

async function renderChapterVideo(
  chapterId: number,
  valid: ValidPanel[],
  outputPath: string,
  watermark: { path: string; x: number; y: number } | null,
  signal: AbortSignal,
  onProgress?: (current: number, total: number, restoredClean: number) => void,
): Promise<void> {
  const clipPaths: string[] = new Array(valid.length)
  let completed = 0
  let restoredClean = 0
  try {
    // As many in flight as there are ffmpeg slots, so a clip's crop and layers aren't prepared far ahead of
    // its encode. The slots themselves are app-wide (shared/media/ffmpeg.ts): two chapters share them.
    await runWithConcurrencyLimit(valid, performanceProfile().ffmpegSlots, async (vp, i) => {
      const clipPath = tmpFile('.mp4')
      clipPaths[i] = clipPath

      const audioFadeInS = i === 0 ? 0.06 : 0
      const audioFadeOutS = i === valid.length - 1 ? 0.08 : 0

      const cleaned = await cleanedPanelRawWithStatus(vp.panel)
      if (cleaned.restored) restoredClean++
      const image = cleaned.image
      if (!image) throw new Error(`Panel ${vp.panel.panelIndex}: could not crop from the raw image`)
      await renderPanelClip({
        image,
        // The same module the editor's program monitor previews from.
        scene: buildScene(image.width, image.height, vp.clip),
        audioPath: vp.audioPath,
        // The clip's own timing, minus the pause renderPanelClip adds back.
        audioDurationSeconds: vp.clip.duration - vp.clip.pause,
        pause: vp.clip.pause,
        audioFadeInS,
        audioFadeOutS,
        outputPath: clipPath,
        watermark,
        signal,
      })

      completed++
      onProgress?.(completed, valid.length, restoredClean)
    })

    await ffmpegConcat(clipPaths, outputPath, signal)
    await applyAudioLayers(chapterId, outputPath, signal)
    await masterVideoAudio(outputPath, signal)
  } finally {
    for (const p of clipPaths) {
      if (p) await fsp.rm(p, { force: true }).catch(() => {})
    }
  }
}

export async function videoStage(ctx: StageRunContext): Promise<void> {
  const collected = await collectValidPanels(ctx.chapterId, ctx.signal)
  const valid = collected.panels
  if (valid.length === 0) return
  ctx.signal.throwIfAborted()

  const restoredAudio = collected.restoredAudio
  ctx.onProgress?.(
    0,
    valid.length,
    restoredAudio
      ? `Restored ${restoredAudio} missing audio file${restoredAudio === 1 ? '' : 's'}; 0/${valid.length} clips`
      : `0/${valid.length} clips`,
  )

  // Once per chapter, before the first clip and outside the retries: a broken setting fails here in
  // milliseconds. The key stored with the video is the mark actually burned in.
  const mark = appWatermark()
  const markKey = watermarkKey(mark)
  const watermark = await prepareWatermark(mark)

  let lastError: unknown
  let succeeded = false
  try {
    for (let attempt = 1; attempt <= config.pipelineMaxRetries; attempt++) {
      ctx.signal.throwIfAborted()
      const tmpChapterVideo = tmpFile('.mp4')
      try {
        await renderChapterVideo(ctx.chapterId, valid, tmpChapterVideo, watermark, ctx.signal, (current, total, restoredClean) => {
          const restored = restoredAudio + restoredClean
          ctx.onProgress?.(
            current,
            total,
            `${current}/${total} clips${restored ? ` · restored ${restored} derived input${restored === 1 ? '' : 's'}` : ''}`,
          )
        })

        const oldVideoAssetId = chaptersRepo.getChapter(ctx.chapterId)?.videoAssetId
        await replaceAsset(oldVideoAssetId, tmpChapterVideo, (newAssetId) => {
          chaptersRepo.updateChapter(ctx.chapterId, { videoAssetId: newAssetId, videoWatermark: markKey, status: 'complete' })
        })
        succeeded = true
        // Best effort only: a completed video is durable even if cache maintenance fails.
        void reconcileDerivedCache()
        break
      } catch (err) {
        if (isCancelled(err)) throw err
        lastError = err
        if (attempt === config.pipelineMaxRetries) {
          console.warn(`[video] Failed to stitch video after ${attempt} attempts:`, err)
        } else {
          console.warn(`[video] Retry video stitch (${attempt}/${config.pipelineMaxRetries}):`, err)
        }
      } finally {
        await fsp.rm(tmpChapterVideo, { force: true }).catch(() => {})
      }
    }
  } finally {
    if (watermark) await fsp.rm(watermark.path, { force: true }).catch(() => {})
  }

  // Rethrow rather than return. Returning normally here made the pipeline mark
  // the stage `done` after every attempt had failed — the run reported success,
  // the UI showed a green stage, and the chapter simply had no video. A stage
  // that produced nothing has failed, and the job row should say so.
  if (!succeeded) {
    throw new Error(`Video stitch failed after ${config.pipelineMaxRetries} attempts: ${String(lastError)}`)
  }
  await rebuildFullRecap(ctx.seriesSlug, ctx.signal)
}

/**
 * "Every chapter that currently has a rendered video" is the `chapters` table's
 * `videoAssetId` column, already ordered by chapter number.
 */
export function rebuildFullRecap(seriesSlug: string, signal?: AbortSignal): Promise<void> {
  // One rebuild per series at a time. Two chapters finishing together each read every chapter's video
  // path, then spent minutes measuring them; the other chapter's replaceAsset deleted a file in the
  // middle of that list (ffmpeg 254, "No such file"). Queued, each rebuild reads paths after the last one is done.
  const prev = recapRebuilds.get(seriesSlug) ?? Promise.resolve()
  const next = prev.then(
    () => rebuildFullRecapNow(seriesSlug, signal),
    () => rebuildFullRecapNow(seriesSlug, signal),
  )
  const tail = next.catch(() => {})
  recapRebuilds.set(seriesSlug, tail)
  void tail.then(() => {
    if (recapRebuilds.get(seriesSlug) === tail) recapRebuilds.delete(seriesSlug)
  })
  return next
}

const recapRebuilds = new Map<string, Promise<void>>()

async function rebuildFullRecapNow(seriesSlug: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const chaptersWithVideo = chaptersRepo
    .listChaptersBySeries(seriesSlug)
    .filter((c) => c.videoAssetId)
    .sort((a, b) => a.chapterNumber - b.chapterNumber)
  if (chaptersWithVideo.length === 0) return

  const paths = chaptersWithVideo.map((c) => resolvePath(c.videoAssetId!)).filter((p): p is string => !!p)
  if (paths.length === 0) return

  const tmpPath = tmpFile('.mp4')
  try {
    await rebuildFullRecapVideo(paths, tmpPath, signal)

    await replaceAsset(seriesRepo.getSeries(seriesSlug)?.fullRecapAssetId, tmpPath, (newAssetId) => {
      seriesRepo.updateSeries(seriesSlug, { fullRecapAssetId: newAssetId })
    })
  } finally {
    await fsp.rm(tmpPath, { force: true }).catch(() => {})
  }
}
