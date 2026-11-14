import { assertNarrationEditable, withNarrationEdit } from './activity'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as jobsRepo from '~/shared/db/repository/jobs'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as panelsRepo from '~/shared/db/repository/panels'
import { synthesizePanelAudio } from '~/features/tts/ttsSynth'

/**
 * Edits one panel's narration and re-synthesizes only that panel's audio. Video
 * restitch is deliberately separate — this queues the video stage as pending
 * and the caller triggers the actual re-render.
 *
 * Keeps the panel's existing emotion/intensity (the edit changes the words, not
 * the beat) but re-derives pacing from the NEW text, so an edited panel is
 * spoken exactly the way a full narration run would have spoken it.
 */
export async function refreshPanelNarration(
  seriesSlug: string,
  chapterNumber: number,
  panelIndex: number,
  narration: string,
): Promise<{ panelId: number; narrationResultId: number }> {
  return withNarrationEdit(seriesSlug, async () => {
    const chapter = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)
    if (!chapter) throw new Error(`Chapter ${chapterNumber} of '${seriesSlug}' not found`)

    const panel = panelsRepo.listPanelsByChapter(chapter.id).find((p) => p.panelIndex === panelIndex)
    if (!panel) throw new Error(`Panel ${panelIndex} not found`)

    const previous = narrationResultsRepo.getLatestNarrationResult(panel.id, DEFAULT_LANGUAGE)
    const emotion = previous?.emotion || 'neutral'
    const intensity = previous?.intensity ?? 0.5

    const wasVoiced = jobsRepo.getLatestJob('chapter', String(chapter.id), 'tts')?.status === 'done'
    const { narration: narrationResult, ttsJob } = narrationResultsRepo.saveNarrationEdit(chapter.id, {
      panelId: panel.id,
      text: narration,
      emotion,
      intensity,
      duration: null,
      // Pacing is worked out at voicing time from the series' voice profile (plan 19), not stored.
      voiceSpeed: null,
      voiceTension: null,
      voicePause: null,
      exaggeration: null,
      delivery: null,
      openHook: null,
      resolvedHook: null,
    })

    if (wasVoiced) jobsRepo.markRunning(ttsJob.id)
    try {
      await synthesizePanelAudio({
        panelId: panel.id,
        language: narrationResult.language,
        narrationResultId: narrationResult.id,
        narration,
        emotion,
        intensity,
      })
      if (wasVoiced) jobsRepo.markDone(ttsJob.id)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      jobsRepo.markFailed(ttsJob.id, message)
      throw new Error(`Narration was saved, but audio generation failed for panel ${panelIndex}: ${message}`)
    }

    return { panelId: panel.id, narrationResultId: narrationResult.id }
  })
}

/**
 * A person's correction of castId's text-only verdict. Turning it ON also stores an empty narration
 * row, because the video skips a panel only when its narration is empty: the flag alone keeps the clip.
 * The old line is replaced. Turning it OFF leaves the panel silent until its
 * narration is edited (or the chapter re-narrated), since an old line would no longer fit.
 */
export function setPanelTextOnly(
  seriesSlug: string,
  chapterNumber: number,
  panelIndex: number,
  textOnly: boolean,
): { panelId: number; textOnly: boolean } {
  const chapter = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)
  if (!chapter) throw new Error(`Chapter ${chapterNumber} of '${seriesSlug}' not found`)
  assertNarrationEditable(seriesSlug)

  const panel = panelsRepo.listPanelsByChapter(chapter.id).find((p) => p.panelIndex === panelIndex)
  if (!panel) throw new Error(`Panel ${panelIndex} not found`)

  panelsRepo.updatePanelTextOnly(panel.id, textOnly)
  const previous = narrationResultsRepo.getLatestNarrationResult(panel.id, DEFAULT_LANGUAGE)
  if (textOnly && previous?.text.trim()) {
    narrationResultsRepo.insertNarrationResult({
      panelId: panel.id,
      text: '',
      emotion: previous.emotion,
      intensity: previous.intensity,
      duration: null,
      voiceSpeed: null,
      voiceTension: null,
      voicePause: null,
      exaggeration: null,
      delivery: null,
      openHook: null,
      resolvedHook: null,
    })
    jobsRepo.createJob({ type: 'video', entityType: 'chapter', entityId: String(chapter.id) })
  }
  return { panelId: panel.id, textOnly }
}
