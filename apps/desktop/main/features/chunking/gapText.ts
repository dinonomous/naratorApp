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
  left: number
  width: number
  top: number
  height: number
}

export interface GapLine {
  box: Box
  text: string
  confidence: number
}

/**
 * Rectangular strips of the chapter image strictly between the first and last panel, split into bands no taller
 * than `bandHeight` with `bandOverlap` rows shared between neighbours. The page width is split at panel x edges so
 * staggered side-by-side panels leave their own column gaps uncovered. Everything above the first panel
 * (cover/credits) and below the last panel (promo/credits) is never scanned.
 */
export function uncoveredBands(panels: readonly Box[], imageWidth: number, imageHeight: number, cfg = GAP_TEXT): GapBand[] {
  const boxes = panels
    .map((p) => ({
      x1: Math.max(0, Math.min(imageWidth, p.x1)),
      x2: Math.max(0, Math.min(imageWidth, p.x2)),
      y1: Math.max(0, Math.min(imageHeight, p.y1)),
      y2: Math.max(0, Math.min(imageHeight, p.y2)),
    }))
    .filter((p) => p.x2 > p.x1 && p.y2 > p.y1)
  if (boxes.length === 0) return []
  const top = Math.min(...boxes.map((p) => p.y1))
  const bottom = Math.max(...boxes.map((p) => p.y2))
  const xs = [...new Set([0, imageWidth, ...boxes.flatMap((p) => [p.x1, p.x2])])].sort((a, b) => a - b)
  const step = Math.max(1, cfg.bandHeight - cfg.bandOverlap)
  const spanSlack = Math.min(cfg.minGapHeight, 16)
  const bands: GapBand[] = []
  let pending: GapBand[] = []

  for (let i = 0; i + 1 < xs.length; i++) {
    const left = xs[i]
    const width = xs[i + 1] - left
    const spans = boxes
      .filter((p) => p.x2 > left && p.x1 < left + width)
      .map((p) => ({ y1: Math.max(top, p.y1), y2: Math.min(bottom, p.y2) }))
      .filter((s) => s.y2 > s.y1)
      .sort((a, b) => a.y1 - b.y1)
    const covered: Array<{ y1: number; y2: number }> = []
    for (const s of spans) {
      const last = covered.at(-1)
      if (last && s.y1 <= last.y2) last.y2 = Math.max(last.y2, s.y2)
      else covered.push({ ...s })
    }
    const gaps: Array<[number, number]> = []
    let cursor = top
    for (const s of covered) {
      if (s.y1 > cursor) gaps.push([cursor, s.y1])
      cursor = Math.max(cursor, s.y2)
    }
    if (cursor < bottom) gaps.push([cursor, bottom])

    const current: GapBand[] = []
    for (const [start, end] of gaps) {
      if (end - start < cfg.minGapHeight) continue
      for (let y = start; y < end; y += step) {
        const height = Math.min(cfg.bandHeight, end - y)
        current.push({ left, width, top: y, height })
        if (y + height >= end) break
      }
    }

    // Rejoin bands across adjacent slabs when their vertical spans overlap: a full-width gutter or a caption
    // spanning a narrow inter-column gap is read as one band.
    const used = new Set<GapBand>()
    const next: GapBand[] = []
    for (const band of current) {
      let match: GapBand | undefined
      let best = 0
      for (const p of pending) {
        if (used.has(p)) continue
        const shared = Math.min(p.top + p.height, band.top + band.height) - Math.max(p.top, band.top)
        if (shared > best) {
          best = shared
          match = p
        }
      }
      if (!match) {
        next.push({ ...band })
        continue
      }
      used.add(match)
      const matchBottom = match.top + match.height
      const bandBottom = band.top + band.height
      const sameSpan = Math.abs(match.top - band.top) <= spanSlack && Math.abs(matchBottom - bandBottom) <= spanSlack
      if (sameSpan) {
        const top = Math.min(match.top, band.top)
        const bottom = Math.max(matchBottom, bandBottom)
        match.top = top
        match.height = bottom - top
        match.width += band.width
        next.push(match)
        continue
      }
      const overlapTop = Math.max(match.top, band.top)
      const overlapBottom = Math.min(matchBottom, bandBottom)
      // The previous slab's non-overlapping part cannot continue into this slab (it is covered there).
      if (match.top < overlapTop) bands.push({ left: match.left, width: match.width, top: match.top, height: overlapTop - match.top })
      if (matchBottom > overlapBottom)
        bands.push({ left: match.left, width: match.width, top: overlapBottom, height: matchBottom - overlapBottom })
      // The current slab's non-overlapping parts stay open for the next slab.
      if (band.top < overlapTop) next.push({ left: band.left, width: band.width, top: band.top, height: overlapTop - band.top })
      if (bandBottom > overlapBottom)
        next.push({ left: band.left, width: band.width, top: overlapBottom, height: bandBottom - overlapBottom })
      next.push({
        left: match.left,
        width: match.width + band.width,
        top: overlapTop,
        height: overlapBottom - overlapTop,
      })
    }
    for (const p of pending) if (!used.has(p)) bands.push(p)
    pending = next
  }
  bands.push(...pending)
  return bands.filter((b) => b.width >= cfg.minSide && b.height >= cfg.minGapHeight).sort((a, b) => a.top - b.top || a.left - b.left)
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
  const area = (box: Box) => Math.max(1, (box.x2 - box.x1) * (box.y2 - box.y1))
  for (const line of candidates) {
    const duplicate = kept.findIndex((k) => sameLine(line.box, k.box))
    if (duplicate < 0) kept.push(line)
    else if (area(line.box) > area(kept[duplicate].box)) kept[duplicate] = line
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
