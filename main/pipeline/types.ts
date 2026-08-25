/**
 * `app/pipeline/graph.py`'s `STAGE_ORDER` — chunking is a separate, one-off
 * pre-stage in Python (run via `run_chunker()`, not part of `run_chapter()`'s
 * loop), so it's not part of this list either; see main/features/chunking/chunk.ts
 * (Phase 4) for that.
 */
export const STAGE_ORDER = ['castId', 'vision', 'narration', 'tts', 'video'] as const

export type Stage = (typeof STAGE_ORDER)[number]

export interface StageRunContext {
  chapterId: number
  seriesSlug: string
  chapterNumber: number
  signal: AbortSignal
  onProgress?: (current: number, total: number, message?: string) => void
}

export type StageHandler = (ctx: StageRunContext) => Promise<void>
