import { overlap, area, type Frame, type FrameBox, type ScoredFrame } from './framing'

/**
 * Plan 37 B2: when a panel's auto frame deserves a model's second look, and what each answer does. Pure and
 * import-light (framing.ts is import-free), so tools/checks/frameCheck.check.ts runs it under plain node.
 */

/** Answer letters in the order the candidates are drawn; D is always the whole panel. */
export const FRAME_CHOICES = ['A', 'B', 'C', 'D', 'none'] as const
export type FrameChoice = (typeof FRAME_CHOICES)[number]

/** A box is cut when the frame covers some of it but leaves a visible share (`tol` of its area) outside. */
export function cutsBox(f: Frame, b: FrameBox, tol: number): boolean {
  const share = overlap({ x1: f[0], y1: f[1], x2: f[2], y2: f[3] }, b) / area(b)
  return share > tol && share < 1 - tol
}

/**
 * The runners-up are close (top two scores within `scoreGap`), or the winner cuts a face or a bubble. No second
 * candidate and no cut = nothing to choose between. Candidates arrive best first (framing.ts `collect`).
 */
export function needsFrameCheck(
  candidates: ScoredFrame[],
  boxes: { faces: FrameBox[]; bubbles: FrameBox[] },
  opts: { scoreGap: number; cutTol: number },
): boolean {
  if (candidates.length === 0) return false
  if (candidates.length > 1 && candidates[0].score - candidates[1].score < opts.scoreGap) return true
  const winner = candidates[0].frame
  return [...boxes.faces, ...boxes.bubbles].some((b) => area(b) > 0 && cutsBox(winner, b, opts.cutTol))
}

export type FrameAction = { kind: 'apply'; frame: Frame } | { kind: 'flag' } | { kind: 'keep' }

/** An answer's effect: a candidate or the full panel is written, `none` is flagged for a person, a letter with no candidate changes nothing. */
export function frameAction(choice: FrameChoice, candidates: Frame[], size: { width: number; height: number }): FrameAction {
  if (choice === 'none') return { kind: 'flag' }
  if (choice === 'D') return { kind: 'apply', frame: [0, 0, size.width, size.height] }
  const frame = candidates['ABC'.indexOf(choice)]
  return frame ? { kind: 'apply', frame } : { kind: 'keep' }
}
