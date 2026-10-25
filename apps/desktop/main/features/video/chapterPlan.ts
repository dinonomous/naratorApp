import * as audioResultsRepo from '~/shared/db/repository/audioResults'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as panelsRepo from '~/shared/db/repository/panels'
import type { AudioResult, NarrationResult } from '~/shared/db/schema'
import { planClips, type ClipPlan } from './clipPlan'

/**
 * The chapter's clip plan read from the DB — the seconds the RENDER produces,
 * without synthesizing anything. What a tRPC handler or another stage may call
 * (music places its beds on it, subtitles time their cues on it); video.ts's
 * collectValidPanels is the render's own version and re-synthesizes missing
 * audio on the way. Where TTS hasn't run, planClips estimates from word counts.
 *
 * Three statements for the whole chapter, not three per panel.
 */
export function chapterClipPlan(chapterId: number): {
  plan: ClipPlan
  /** Latest narration per panel id — the text and emotion each clip was planned from. */
  narration: Map<number, NarrationResult>
  /** Latest audio row per panel id — durations, and the word timings the subtitles are cut on. */
  audio: Map<number, AudioResult>
} {
  const panels = panelsRepo.listPanelsByChapter(chapterId)
  const narration = new Map(
    narrationResultsRepo.listLatestNarrationResultsByChapter(chapterId, DEFAULT_LANGUAGE).map((n) => [n.panelId, n]),
  )
  const audio = new Map(audioResultsRepo.listLatestAudioResultsByChapter(chapterId).map((a) => [a.panelId, a]))

  const plan = planClips(
    panels.map((panel) => ({
      panelId: panel.id,
      panelIndex: panel.panelIndex,
      narration: narration.get(panel.id)?.text ?? null,
      emotion: narration.get(panel.id)?.emotion ?? null,
      audioDurationSeconds: audio.get(panel.id)?.durationSeconds ?? null,
      appliedPause: audio.get(panel.id)?.appliedPause ?? null,
      hasBbox: panel.bboxX1 !== null && panel.bboxY1 !== null && panel.bboxX2 !== null && panel.bboxY2 !== null,
      effect: panel.videoEffect,
    })),
  )
  return { plan, narration, audio }
}
