import * as chaptersRepo from '~/shared/db/repository/chapters'
import type { Chapter, ChapterRange } from '~/shared/db/schema'
import { resolvePath } from '~/shared/storage'
import { probeDuration } from '~/shared/media/ffmpeg'
import { introCues } from './introRender'
import { chapterSubtitleCues } from './subtitles'
import { offsetCues, type SubtitleCue } from './srt'
import type { RangeMarker } from './chapterBlock'

/**
 * A range's measured timing: its subtitle cues in video order, where each
 * chapter (and the intro) starts, and the measured video length. The SRT
 * export, YouTube captions and the description's chapter timestamps all read
 * this one calculation so they can never disagree.
 */
export interface RangeChapterTiming {
  chapter: Chapter
  start: number
  duration: number
}

export interface RangeTiming {
  cues: SubtitleCue[]
  estimated: number
  total: number | null
  /** Intro (if present) and each chapter's start in the video, with its label. */
  markers: RangeMarker[]
  chapters: RangeChapterTiming[]
}

export function memberChapters(range: ChapterRange): Chapter[] {
  const ids: number[] = JSON.parse(range.chapterIdsJson)
  const byId = new Map(chaptersRepo.listChaptersByIds(ids).map((c) => [c.id, c]))
  return ids.map((id) => {
    const chapter = byId.get(id)
    if (!chapter) throw new Error(`Chapter ${id} in this range no longer exists`)
    return chapter
  })
}

export async function rangeTiming(range: ChapterRange): Promise<RangeTiming> {
  const cues: SubtitleCue[] = []
  const markers: RangeMarker[] = []
  const chapters: RangeChapterTiming[] = []
  let offset = 0
  let estimated = 0

  if (range.videoIntroKey) {
    if (range.videoIntroKey !== range.introKey) {
      throw new Error('The intro changed after this video was rendered. Render the range again, then use its subtitles.')
    }
    const intro = introCues(range)
    cues.push(...intro)
    const introPath = range.introAssetId ? resolvePath(range.introAssetId) : null
    offset = (introPath ? await probeDuration(introPath) : null) ?? intro[intro.length - 1]?.end ?? 0
    if (offset > 0.5) markers.push({ start: 0, title: 'Intro' })
  }

  for (const chapter of memberChapters(range)) {
    const timed = await chapterSubtitleCues(chapter.id)
    cues.push(...offsetCues(timed.cues, offset))
    estimated += timed.estimated
    markers.push({ start: offset, title: `Chapter ${chapter.chapterNumber}${chapter.title ? ` — ${chapter.title}` : ''}` })
    chapters.push({ chapter, start: offset, duration: timed.seconds })
    offset += timed.seconds
  }

  const videoPath = range.videoAssetId ? resolvePath(range.videoAssetId) : null
  const total = videoPath ? await probeDuration(videoPath) : null
  const outro = range.outroText?.trim()
  if (outro && total !== null && total - offset > 1) cues.push({ start: offset, end: total, text: outro })

  return { cues, estimated, total, markers, chapters }
}
