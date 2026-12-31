import type { Box } from '../../shared/media/panelGeometry'

/**
 * Pure geometry and filtering for the chunk stage's between-panel text pass. Text found outside every detected
 * panel is kept as a text-only panel: the chunk canvas already draws panels, and vision reads text-only panels
 * with the local OCR instead of the vision model (shared/media/textOnlyPanel.ts). Import-free for tools/checks.
 */
export interface GapTextConfig {
  /** Tallest strip sent to the text detector at once; long gutters are split into overlapping strips. */
  bandHeight: number
  /** Overlap between consecutive strips of one long gutter, so a text line cut by a strip edge is still read whole. */
  bandOverlap: number
  /** A gutter shorter than this cannot hold a readable line. */
  minGapHeight: number
  /** Every OCR line must be at least this sure (the same bar vision's text-only reader uses). */
  minConfidence: number
  /** Letters/digits a line needs to be text rather than an OCR speck. */
  minAlnum: number
  /** Shortest box side a text-only panel may have (image px). */
  minSide: number
}

export const GAP_TEXT: GapTextConfig = {
  bandHeight: 1600,
  bandOverlap: 120,
  minGapHeight: 16,
  minConfidence: 0.9,
  minAlnum: 2,
  minSide: 20,
}

export interface GapBand {
  top: number
  height: number
}

export interface GapLine {
  box: Box
  text: string
  confidence: number
}

/**
 * Strips of the chapter image strictly between the first and last panel, split into bands no taller than
 * `bandHeight` with `bandOverlap` rows shared between neighbours. Panels are sorted and their spans merged, so
 * overlapping or side-by-side panels still leave no panel row inside a band. Everything above the first panel
 * (cover/credits) and below the last panel (promo/credits) is never scanned.
 */
export function uncoveredBands(panels: readonly Box[], imageHeight: number, cfg = GAP_TEXT): GapBand[] {
  const spans = panels
    .map((p) => ({ y1: Math.max(0, Math.min(imageHeight, p.y1)), y2: Math.max(0, Math.min(imageHeight, p.y2)) }))
    .filter((s) => s.y2 > s.y1)
    .sort((a, b) => a.y1 - b.y1)
  const covered: Array<{ y1: number; y2: number }> = []
  for (const s of spans) {
    const last = covered.at(-1)
    if (last && s.y1 <= last.y2) last.y2 = Math.max(last.y2, s.y2)
    else covered.push({ ...s })
  }
  const gaps: Array<[number, number]> = []
  for (let i = 0; i + 1 < covered.length; i++) {
    const y1 = covered[i].y2
    const y2 = covered[i + 1].y1
    if (y2 > y1) gaps.push([y1, y2])
  }

  const step = Math.max(1, cfg.bandHeight - cfg.bandOverlap)
  const bands: GapBand[] = []
  for (const [start, end] of gaps) {
    if (end - start < cfg.minGapHeight) continue
    for (let top = start; top < end; top += step) {
      const height = Math.min(cfg.bandHeight, end - top)
      bands.push({ top, height })
      if (top + height >= end) break
    }
  }
  return bands
}

/** Clamped, confident, non-speck OCR lines in chapter-image coordinates, with duplicates from band overlap removed. */
export function cleanGapLines(lines: readonly GapLine[], imageWidth: number, imageHeight: number, cfg = GAP_TEXT): Box[] {
  const candidates = lines
    .map((l) => ({
      ...l,
      box: {
        x1: Math.max(0, Math.min(imageWidth, l.box.x1)),
        y1: Math.max(0, Math.min(imageHeight, l.box.y1)),
        x2: Math.max(0, Math.min(imageWidth, l.box.x2)),
        y2: Math.max(0, Math.min(imageHeight, l.box.y2)),
      },
    }))
    .filter((l) => l.confidence >= cfg.minConfidence && alnumCount(l.text) >= cfg.minAlnum)
    .filter((l) => l.box.x2 - l.box.x1 >= cfg.minSide && l.box.y2 - l.box.y1 >= cfg.minSide)
    .sort((a, b) => b.confidence - a.confidence || a.box.y1 - b.box.y1)

  const kept: GapLine[] = []
  for (const line of candidates) {
    if (kept.some((k) => sameLine(line.box, k.box))) continue
    kept.push(line)
  }
  return kept
    .map((l) => ({
      x1: Math.round(l.box.x1),
      y1: Math.round(l.box.y1),
      x2: Math.round(l.box.x2),
      y2: Math.round(l.box.y2),
    }))
    .sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)
}

function alnumCount(text: string): number {
  return (text.match(/[A-Za-z0-9]/g) ?? []).length
}

function sameLine(a: Box, b: Box): boolean {
  const inter = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))
  if (inter === 0) return false
  const area = (box: Box) => Math.max(1, (box.x2 - box.x1) * (box.y2 - box.y1))
  return inter / Math.min(area(a), area(b)) >= 0.5
}
