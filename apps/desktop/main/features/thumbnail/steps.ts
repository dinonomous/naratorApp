/**
 * The thumbnail graph's steps, the progress event each one reports, and the
 * key a run is streamed under. Import-free on purpose: the renderer
 * value-imports this for its live progress list (the same way it reads
 * pipeline/types.ts), so the step order has one source.
 */

/** In run order. `shortlist` only runs for a range over the detail cutoff, and may run several rounds. */
export const THUMBNAIL_STEPS = ['scope', 'shortlist', 'digest', 'pickHook', 'gatherRefs', 'writePrompt', 'render'] as const

export type ThumbnailStep = (typeof THUMBNAIL_STEPS)[number]

export interface ThumbnailProgress {
  step: ThumbnailStep
  /** `note` is one line of what the step found; `failed` carries the error message. */
  kind: 'start' | 'note' | 'done' | 'failed'
  text: string
  /** The note that sums the step up — what stays on screen once the step is done. */
  headline?: boolean
}

export interface ThumbnailEvent extends ThumbnailProgress {
  key: string
  /** ms since epoch, stamped in main — the renderer's elapsed timers count from it. */
  at: number
}

/** What a generate run is streamed under. One per range / series cover, so two can run at once. */
export const thumbnailProgressKey = {
  range: (rangeId: number) => `range:${rangeId}`,
  series: (seriesSlug: string) => `series:${seriesSlug}`,
}
