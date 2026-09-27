import log from '~/core/logger'
import * as audioLayersRepo from '~/shared/db/repository/audioLayers'
import * as musicAnalysisRepo from '~/shared/db/repository/musicAnalysis'
import * as musicTracksRepo from '~/shared/db/repository/musicTracks'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { getAsset } from '~/shared/storage'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as audioResultsRepo from '~/shared/db/repository/audioResults'
// A cue is placed in the seconds the RENDER will produce, so music reads the
// video's own clip plan. Read-only: unlike video.ts's collectValidPanels this
// re-synthesizes nothing, so scoring stays a click rather than an hour of TTS —
// where TTS hasn't run, planClips estimates from word counts.
import { planClips } from '~/features/video/clipPlan'
import { ensureAnalysis } from './analysis'
import { planMusic, type MusicClip, type MusicTrackChoice } from './musicPlan'
import type { AudioLayer } from '~/shared/db/schema'
import type { StageRunContext } from '~/pipeline/types'

export interface ScoreResult {
  placed: AudioLayer[]
  /** How many beds the previous score left, now replaced. */
  replaced: number
  /** How many tracks the music library holds — 0 explains an empty score. */
  tagged: number
}

/**
 * Lays a chapter's beds, replacing the last score. The ONE entry point — the
 * stage and the editor's Score button both land here. Idempotent, and only over
 * its own rows: a hand-placed sound has no `musicEmotion` and is never touched.
 */
export async function scoreChapter(
  chapterId: number,
  options: { minCueSeconds?: number; fadeSeconds?: number } = {},
): Promise<ScoreResult> {
  const tracks = musicTracksRepo.listMusicTracks()
  if (tracks.length === 0) {
    return { placed: [], replaced: audioLayersRepo.deleteMusicByChapter(chapterId).length, tagged: 0 }
  }

  // Cached, so usually a no-op; a failure leaves the track unmeasured, not unusable.
  const assetIds = [...new Set(tracks.map((t) => t.assetId))]
  for (const assetId of assetIds) await ensureAnalysis(assetId)
  const analysis = musicAnalysisRepo.listMusicAnalysis(assetIds)

  const library: MusicTrackChoice[] = tracks.map((track) => {
    const measured = analysis.get(track.assetId)
    return {
      assetId: track.assetId,
      emotion: track.emotion,
      loudnessLufs: measured?.loudnessLufs ?? null,
      energy: measured?.energy ?? null,
      duration: measured?.durationSeconds ?? null,
      leadInSeconds: measured?.leadInSeconds ?? 0,
      tailSeconds: measured?.tailSeconds ?? 0,
    }
  })

  // Three statements for a whole chapter, not three per panel.
  const panels = panelsRepo.listPanelsByChapter(chapterId).sort((a, b) => a.panelIndex - b.panelIndex)
  const narration = new Map(
    narrationResultsRepo.listLatestNarrationResultsByChapter(chapterId).map((n) => [n.panelId, n]),
  )
  const audio = new Map(
    audioResultsRepo.listLatestAudioResultsByChapter(chapterId).map((a) => [a.panelId, a]),
  )
  const { clips } = planClips(
    panels.map((panel) => ({
      panelId: panel.id,
      panelIndex: panel.panelIndex,
      narration: narration.get(panel.id)?.text ?? null,
      emotion: narration.get(panel.id)?.emotion ?? null,
      audioDurationSeconds: audio.get(panel.id)?.durationSeconds ?? null,
      appliedPause: audio.get(panel.id)?.appliedPause ?? null,
      hasBbox: panel.bboxX1 !== null && panel.bboxY1 !== null && panel.bboxX2 !== null && panel.bboxY2 !== null,
    })),
  )
  const musicClips: MusicClip[] = clips.map((clip) => ({
    start: clip.start,
    duration: clip.duration,
    emotion: clip.emotion,
    intensity: narration.get(clip.panelId)?.intensity ?? 0,
  }))

  const cues = planMusic(musicClips, library, options)
  const replaced = audioLayersRepo.deleteMusicByChapter(chapterId).length
  // Beds sit under the user's own sounds in the editor. (The mix ignores tracks.)
  const bedTrack = audioLayersRepo
    .listManualByChapter(chapterId)
    .reduce((max, layer) => Math.max(max, layer.track + 1), 0)

  const placed = cues.map((cue) =>
    audioLayersRepo.insertAudioLayer({
      chapterId,
      assetId: cue.assetId,
      startSeconds: cue.start,
      clipSeconds: cue.length,
      sourceOffsetSeconds: cue.offset,
      loopSeconds: cue.loopSeconds,
      fadeSeconds: cue.fade,
      gain: cue.gain,
      track: bedTrack,
      musicEmotion: cue.emotion,
      durationSeconds: library.find((t) => t.assetId === cue.assetId)?.duration ?? null,
      label: getAsset(cue.assetId)?.originalName ?? null,
    }),
  )
  return { placed, replaced, tagged: tracks.length }
}

/**
 * The stage. After `tts` because a cue is placed in absolute chapter seconds,
 * which only exist once the panels are voiced. Degrades rather than fails: an
 * empty library must not fail a chapter that is already narrated and voiced.
 */
export async function musicStage(ctx: StageRunContext): Promise<void> {
  ctx.onProgress?.(0, 1, 'scoring')
  try {
    const { placed, replaced, tagged } = await scoreChapter(ctx.chapterId)
    if (tagged === 0) {
      log.info(`[Music] ${ctx.seriesSlug} #${ctx.chapterNumber}: no tagged music — nothing to score`)
    } else {
      log.info(
        `[Music] ${ctx.seriesSlug} #${ctx.chapterNumber}: ${placed.length} cue(s) from ${tagged} tagged track(s)` +
          (replaced > 0 ? `, replacing ${replaced}` : ''),
      )
    }
    ctx.onProgress?.(1, 1, `${placed.length} cues`)
  } catch (err) {
    if (ctx.signal.aborted) throw err
    log.warn(`[Music] Scoring failed for chapter ${ctx.chapterId}: ${err instanceof Error ? err.message : String(err)}`)
  }
}
