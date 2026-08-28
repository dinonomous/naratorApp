/**
 * Chunking is deliberately absent: it is a one-off pre-stage run before this
 * loop, not part of it. See main/features/chunking/chunk.ts.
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
