import fsp from 'fs/promises'
import { dialog } from 'electron'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import { probeDuration } from '~/shared/media/ffmpeg'
import { resolvePath } from '~/shared/storage'
import { chapterClipPlan } from './chapterPlan'
import { cuesFromClips, toSrt, type SubtitleCue } from './srt'

/**
 * A chapter's subtitle cues and how long it lasts on screen — the measured
 * video when there is one, the plan otherwise — which is what a range needs to
 * offset the chapter after it.
 */
export async function chapterSubtitleCues(chapterId: number): Promise<{ cues: SubtitleCue[]; seconds: number }> {
  const { plan, narration } = chapterClipPlan(chapterId)
  const videoAssetId = chaptersRepo.getChapter(chapterId)?.videoAssetId
  const videoPath = videoAssetId ? resolvePath(videoAssetId) : null
  const rendered = videoPath ? await probeDuration(videoPath) : null

  const text = new Map([...narration].map(([panelId, n]) => [panelId, n.text]))
  return { cues: cuesFromClips(plan.clips, text), seconds: rendered ?? plan.totalDuration }
}

/** Asks where to save, writes the .srt. `saved: false` = the user cancelled. */
export async function saveSrtFile(
  defaultName: string,
  cues: SubtitleCue[],
): Promise<{ saved: false } | { saved: true; path: string; cues: number }> {
  if (cues.length === 0) throw new Error('Nothing to caption yet — this needs narration first.')
  const { canceled, filePath } = await dialog.showSaveDialog({
    defaultPath: defaultName.toLowerCase().endsWith('.srt') ? defaultName : `${defaultName}.srt`,
    filters: [{ name: 'SubRip subtitles', extensions: ['srt'] }],
  })
  if (canceled || !filePath) return { saved: false }
  await fsp.writeFile(filePath, toSrt(cues), 'utf8')
  return { saved: true, path: filePath, cues: cues.length }
}
