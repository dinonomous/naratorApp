/** Legacy word-range repair used by shorts assignment. */
export function clampToDisjointRanges<T extends { panel_id: number; from?: number; to?: number }>(chunks: T[]): T[] {
  let lastTo = 0
  const out: T[] = []
  for (const c of [...chunks].sort((a, b) => a.panel_id - b.panel_id)) {
    const to = Number(c.to ?? 0)
    if (!Number.isFinite(to) || to <= lastTo) continue // cut, or entirely inside what came before
    const from = Math.max(Number(c.from ?? 0) || 0, lastTo + 1)
    if (from > to) continue
    out.push({ ...c, from, to })
    lastTo = to
  }
  return out
}

/**
 * Gives every segment to some panel. Run on clampToDisjointRanges' output.
 *
 * TAG_OUTPUT asks for no stranded segments, and that was the only thing enforcing it. A segment tag
 * skips is prose narrate wrote and nobody ever hears — mid-sentence, it splices the video's audio:
 * "everything, rock, blade, | One gem on the bracelet has gone dark" lost the 30 words between them.
 * A gap joins the panel before it (the line it continues); segments before the first range join the
 * first panel. Panels tag cut entirely stay cut: only the ranges that exist grow.
 */
export function coverAllSegments<T extends { from?: number; to?: number }>(ranges: T[], segmentCount: number): T[] {
  return ranges.map((r, i) => ({
    ...r,
    from: i === 0 ? 1 : Number(r.from),
    to: i === ranges.length - 1 ? Math.max(Number(r.to), segmentCount) : Number(ranges[i + 1].from) - 1,
  }))
}
