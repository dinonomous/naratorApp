import { config } from '~/core/config'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as jobsRepo from '~/shared/db/repository/jobs'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as panelsRepo from '~/shared/db/repository/panels'
import { synthesizePanelAudio } from '~/features/tts/ttsSynth'

/**
 * Ported from `app/services/panel_narration_refresh.py::refresh_panel_narration`
 * — edits one panel's narration and re-synthesizes only that panel's audio.
 * Video restitch is deliberately separate (queues the video stage as
 * pending; the caller triggers the actual re-render).
 *
 * Python keeps the panel's *existing* emotion/intensity but resets
 * voice_speed/voice_tension/voice_pause to flat defaults on every manual
 * edit (`_chunk_for_panel` in `panel_narration_refresh.py`) — it does NOT
 * recompute pacing from the new text via `apply_chunk_pacing`. That's a
 * deliberate (if perhaps surprising) choice in the source app: a manual
 * narration edit loses the "smart" auto-pacing a full narration-stage run
 * would have given it. Ported as-is, not "fixed," per the migration's
 * fidelity mandate.
 */
export async function refreshPanelNarration(
  seriesSlug: string,
  chapterNumber: number,
  panelIndex: number,
  narration: string,
): Promise<{ panelId: number; narrationResultId: number }> {
  const chapter = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)
  if (!chapter) throw new Error(`Chapter ${chapterNumber} of '${seriesSlug}' not found`)

  const panel = panelsRepo.listPanelsByChapter(chapter.id).find((p) => p.panelIndex === panelIndex)
  if (!panel) throw new Error(`Panel ${panelIndex} not found`)

  const previous = narrationResultsRepo.getLatestNarrationResult(panel.id)
  const emotion = previous?.emotion || 'neutral'
  const intensity = previous?.intensity ?? 0.5
  const voiceSpeed = 1.0
  const voiceTension = config.ttsVoiceDefaultTension
  const voicePause = 0.0

  const narrationResult = narrationResultsRepo.insertNarrationResult({
    panelId: panel.id,
    text: narration,
    emotion,
    intensity,
    duration: previous?.duration ?? 1.2,
    voiceSpeed,
    voiceTension,
    voicePause,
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
        narrationResultId: narrationResult.id,
        narration,
        emotion,
        intensity,
        voiceSpeed,
        voiceTension,
        voicePause,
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
