/**
 * The thumbnail graph's steps, the progress event each one reports, and the
 * key a run is streamed under. Import-free on purpose: the renderer
 * value-imports this for its live progress list (the same way it reads
 * pipeline/types.ts), so the step order has one source.
 */

/**
 * In run order. `shortlist` only runs for a range over the detail cutoff, and may run several rounds.
 * `review` checks every image; `fix` only runs when a review found something, and may alternate with it.
 */
export const THUMBNAIL_STEPS = ['scope', 'shortlist', 'digest', 'pickHook', 'gatherRefs', 'writePrompt', 'render', 'review', 'fix'] as const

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

/**
 * An EDIT's steps. It is one image call with no graph in front of it, so it
 * reports as `render` alone and the progress view is told to draw only that row.
 */
export const EDIT_STEPS = ['render'] as const satisfies readonly ThumbnailStep[]

/**
 * The most of an edit instruction that reaches the image model. Here rather
 * than in prompts.ts because the renderer caps its input field at the same
 * number, and prompts.ts pulls in zod.
 */
export const MAX_EDIT_INSTRUCTION = 400

/** What a generate run is streamed under. One per range / series cover, so two can run at once. */
export const thumbnailProgressKey = {
  range: (rangeId: number) => `range:${rangeId}`,
  series: (seriesSlug: string) => `series:${seriesSlug}`,
}
