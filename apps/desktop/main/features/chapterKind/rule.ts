/**
 * Plan 37 K2: which chapters are WORTH asking a model about whether they are a side story. Pure and import-free
 * (tools/checks/chapterKind.check.ts). Free rules only; the "title card differs from the series' usual one" rule
 * needs the images and is left to the model's look at the first panels.
 */

/** Words a source puts in the title of a chapter that is not the main story. */
const SIDE_TITLE = /\b(side\s*story|gaiden|spin-?off|omake|special|extra|bonus|notice|hiatus|announcement|q\s*&\s*a)\b/i

/** Fewer chapters than this and a "median" says nothing about what is usual. */
const MIN_SAMPLE = 3

/** The median panel count of the chapters that have panels, or 0 when too few chapters to call anything unusual. */
export function medianPanels(panelCounts: number[]): number {
  const counts = panelCounts.filter((n) => n > 0).sort((a, b) => a - b)
  if (counts.length < MIN_SAMPLE) return 0
  const mid = counts.length >> 1
  return counts.length % 2 ? counts[mid] : (counts[mid - 1] + counts[mid]) / 2
}

/** Why a chapter looks like a side story; empty = no reason to ask. */
export function chapterKindSuspect(input: { title: string | null; panelCount: number; seriesMedianPanels: number }): string[] {
  const reasons: string[] = []
  const word = input.title && SIDE_TITLE.exec(input.title)?.[1]
  if (word) reasons.push(`title says "${word.toLowerCase()}"`)
  if (input.seriesMedianPanels > 0 && input.panelCount > 0 && input.panelCount < input.seriesMedianPanels / 2)
    reasons.push(`${input.panelCount} panels against about ${Math.round(input.seriesMedianPanels)} usually`)
  return reasons
}
