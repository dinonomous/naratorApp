import { config } from '~/core/config'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as jobsRepo from '~/shared/db/repository/jobs'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as panelsRepo from '~/shared/db/repository/panels'
import { synthesizePanelAudio } from '~/features/tts/ttsSynth'

/**
 * Refuses an edit while a run owns this chapter: the narration stage would overwrite it when it writes
 * the chapter, and tts/video would voice half of it. Injected by main.ts (features can't import pipeline/).
 */
let editGate: (chapter: { seriesSlug: string; chapterNumber: number }) => void = () => {}

export function setNarrationEditGate(gate: typeof editGate): void {
  editGate = gate
}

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
  const chapter = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)
  if (!chapter) throw new Error(`Chapter ${chapterNumber} of '${seriesSlug}' not found`)
  editGate(chapter)

  const panel = panelsRepo.listPanelsByChapter(chapter.id).find((p) => p.panelIndex === panelIndex)
  if (!panel) throw new Error(`Panel ${panelIndex} not found`)

  const previous = narrationResultsRepo.getLatestNarrationResult(panel.id, DEFAULT_LANGUAGE)
  const emotion = previous?.emotion || 'neutral'
  const intensity = previous?.intensity ?? 0.5

  const narrationResult = narrationResultsRepo.insertNarrationResult({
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

  let lastError: unknown
  for (let attempt = 1; attempt <= config.pipelineMaxRetries; attempt++) {
    try {
      await synthesizePanelAudio({
        panelId: panel.id,
        language: narrationResult.language,
        narrationResultId: narrationResult.id,
        narration,
        emotion,
        intensity,
      })
      lastError = undefined
      break
    } catch (err) {
      lastError = err
    }
  }
  if (lastError) {
    const message = lastError instanceof Error ? lastError.message : String(lastError)
    throw new Error(`TTS failed for panel ${panelIndex}: ${message}`)
  }

  // Mirrors `set_chapter_stage(slug, chapter, "video", "pending")` — vision/
  // narration/tts stay "done"; only video needs to be redone.
  jobsRepo.createJob({ type: 'video', entityType: 'chapter', entityId: String(chapter.id) })

  return { panelId: panel.id, narrationResultId: narrationResult.id }
}

/**
 * A person's correction of castId's text-only verdict. Turning it ON also stores an empty narration
 * row, because the video skips a panel only when its narration is empty: the flag alone keeps the clip.
 * The old line stays as the previous row, and turning it OFF leaves the panel silent until its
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
  editGate(chapter)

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
