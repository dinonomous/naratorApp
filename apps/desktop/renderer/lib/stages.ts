// pipeline/types.ts is import-free, so the renderer reads the real stage order
// instead of keeping a copy that drifts.
import {
  AudioLines,
  Clapperboard,
  Eye,
  Feather,
  LayoutGrid,
  ScanFace,
  UserRoundCheck,
  type LucideIcon,
} from 'lucide-react'
import { CHAPTER_STAGES, REVIEW_AFTER, STAGE_ORDER, type ChapterStage, type Stage } from '~/pipeline/types'

export { CHAPTER_STAGES, STAGE_ORDER, type ChapterStage, type Stage }

/**
 * What each stage is called, what it does in words a reader of the timeline
 * needs, and its icon. Its colour is the `tile-<stage>` class in globals.css.
 */
export const STAGE_INFO: Record<ChapterStage, { label: string; does: string; icon: LucideIcon }> = {
  chunk: { label: 'Chunk', does: 'Cut the page into panels', icon: LayoutGrid },
  castId: { label: 'Cast ID', does: 'Match every face to the cast', icon: ScanFace },
  vision: { label: 'Vision', does: 'Read what happens in each panel', icon: Eye },
  narration: { label: 'Narration', does: 'Write the narration', icon: Feather },
  tts: { label: 'TTS', does: 'Voice each line', icon: AudioLines },
  video: { label: 'Video', does: 'Render the chapter video', icon: Clapperboard },
  castResolve: { label: 'Cast names', does: 'Name new faces for the next chapter', icon: UserRoundCheck },
}

export function isChapterStage(type: string): type is ChapterStage {
  return type in STAGE_INFO
}

/** Every job type the Activity log can hold, not only chapter stages. */
const JOB_LABELS: Record<string, string> = {
  scrape: 'Pull images',
  thumbnail: 'Thumbnail',
  music: 'Music',
  castEnroll: 'Cast enrol',
  panel_narration_refresh: 'Narration edit',
}

export function stageLabel(type: string): string {
  return isChapterStage(type) ? STAGE_INFO[type].label : (JOB_LABELS[type] ?? type)
}

/**
 * Where a run stops for a person to check the work. Chunk always does (it is
 * its own run); the rest come from main's REVIEW_AFTER.
 */
export function reviewAfter(stage: ChapterStage): string | null {
  if (stage === 'chunk') return 'Review panels'
  if (REVIEW_AFTER.has(stage)) return stage === 'castId' ? 'Review faces' : 'Review'
  return null
}

export type StageStatuses = Partial<Record<ChapterStage, string>>

export interface ChapterState {
  label: string
  tone: 'brand' | 'success' | 'destructive' | 'warning' | 'secondary'
  running?: boolean
  /** Stopped at a review checkpoint, or failed: waiting on the user. */
  needsYou?: boolean
}

/**
 * Where a chapter stands, in words: the one status the header, the chapter
 * table and the overview all show.
 *
 * The chapter row's own `complete` wins over the job log: chapters processed
 * before a stage existed (castId arrived late) have holes in their history,
 * and a chapter with its video rendered is done whatever the log is missing.
 * For the same reason the next step is judged AFTER the last stage that ran,
 * not at the first hole. Cast names is left out of "done": it prepares the
 * NEXT chapter, and this one is finished without it.
 */
export function chapterState(
  stages: StageStatuses,
  chapter: { hasImage: boolean; complete: boolean },
): ChapterState {
  if (!chapter.hasImage) return { label: 'Not pulled', tone: 'secondary' }
  const running = CHAPTER_STAGES.find((s) => stages[s] === 'running')
  if (running) return { label: `${STAGE_INFO[running].label} running`, tone: 'brand', running: true }
  if (chapter.complete) return { label: 'Done', tone: 'success' }
  const failed = CHAPTER_STAGES.find((s) => stages[s] === 'failed')
  if (failed) return { label: `Failed at ${STAGE_INFO[failed].label}`, tone: 'destructive', needsYou: true }
  let lastDone = -1
  CHAPTER_STAGES.forEach((s, i) => {
    if (stages[s] === 'done') lastDone = i
  })
  if (lastDone === -1) return { label: 'Ready to chunk', tone: 'secondary' }
  const next = CHAPTER_STAGES.slice(lastDone + 1).find((s) => stages[s] !== 'done')
  if (!next || next === 'castResolve') return { label: 'Done', tone: 'success' }
  const review = reviewAfter(CHAPTER_STAGES[lastDone])
  if (review) return { label: review, tone: 'warning', needsYou: true }
  return { label: `Stopped before ${STAGE_INFO[next].label}`, tone: 'secondary' }
}
