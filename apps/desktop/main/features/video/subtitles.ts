import fsp from 'fs/promises'
import { dialog } from 'electron'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import { probeDuration } from '~/shared/media/ffmpeg'
import { resolvePath } from '~/shared/storage'
import { chapterClipPlan } from './chapterPlan'
import { DEFAULT_LANGUAGE, getLanguage } from '~/shared/language'
import { panelCues, parseWordTimings } from '~/features/subtitles/cues'
import { cleanNarrationText } from '~/features/narration/prompts/common'
import { toSrt, type SubtitleCue } from './srt'

/**
 * A chapter's subtitle cues and how long it lasts on screen — the measured
 * video when there is one, the plan otherwise — which is what a range needs to
 * offset the chapter after it. `estimated` = panels with no usable word timings, timed by characters.
 */
export async function chapterSubtitleCues(chapterId: number): Promise<{ cues: SubtitleCue[]; seconds: number; estimated: number }> {
  const { plan, narration, audio } = chapterClipPlan(chapterId)
  const videoAssetId = chaptersRepo.getChapter(chapterId)?.videoAssetId
  const videoPath = videoAssetId ? resolvePath(videoAssetId) : null
  const rendered = videoPath ? await probeDuration(videoPath) : null

  const language = getLanguage(DEFAULT_LANGUAGE)
  const cues: SubtitleCue[] = []
  let estimated = 0
  for (const clip of plan.clips) {
    const text = cleanNarrationText(narration.get(clip.panelId)?.text ?? '')
    if (!text) continue
    // Speech starts after the clip's pause — the picture is already moving.
    const timings = parseWordTimings(audio.get(clip.panelId)?.wordTimings)
    const panel = panelCues({ text, start: clip.start + clip.pause, end: clip.start + clip.duration, timings }, language)
    cues.push(...panel.cues)
    if (panel.estimated) estimated++
  }
  return { cues, seconds: rendered ?? plan.totalDuration, estimated }
}

/** Asks where to save, writes the .srt. `saved: false` = the user cancelled. */
export async function saveSrtFile(
  defaultName: string,
  cues: SubtitleCue[],
  estimated = 0,
): Promise<{ saved: false } | { saved: true; path: string; cues: number; estimated: number }> {
  if (cues.length === 0) throw new Error('Nothing to caption yet — this needs narration first.')
  const { canceled, filePath } = await dialog.showSaveDialog({
    defaultPath: defaultName.toLowerCase().endsWith('.srt') ? defaultName : `${defaultName}.srt`,
    filters: [{ name: 'SubRip subtitles', extensions: ['srt'] }],
  })
  if (canceled || !filePath) return { saved: false }
  await fsp.writeFile(filePath, toSrt(cues), 'utf8')
  return { saved: true, path: filePath, cues: cues.length, estimated }
}
