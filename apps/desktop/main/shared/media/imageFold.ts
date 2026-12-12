/**
 * How an image fits a harness's long-edge limit (Claude Code ends a session on an image over 2,000 px once a
 * conversation holds more than 20; Codex fits every image into 2048x768). A tall panel is FOLDED into two side-by-side
 * halves rather than shrunk, because shrinking is what loses the bubble tails. Import-free (tools/checks/imageFold.check.ts).
 */

export const MCP_MAX_EDGE = 2000
export const FOLD_GUTTER = 16

export type FoldLayout =
  | { kind: 'keep' }
  /** Left column = the top `halfHeight` rows, right column = the rest, `FOLD_GUTTER` apart. */
  | { kind: 'fold'; width: number; height: number; halfHeight: number }
  | { kind: 'scale'; width: number; height: number }

export function foldLayout(w: number, h: number, cap = MCP_MAX_EDGE): FoldLayout {
  if (Math.max(w, h) <= cap) return { kind: 'keep' }
  const halfHeight = Math.ceil(h / 2)
  const foldedWidth = 2 * w + FOLD_GUTTER
  if (h > w && halfHeight <= cap && foldedWidth <= cap) return { kind: 'fold', width: foldedWidth, height: halfHeight, halfHeight }
  const k = cap / Math.max(w, h)
  return { kind: 'scale', width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) }
}
