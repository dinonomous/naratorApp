/**
 * Animated panels (plan 36), the pure half. Import-free: the renderer's editor monitor value-imports
 * `frameAt`, and tools/checks/panelAnimation.check.ts runs all of it under plain node.
 *
 * A chapter's still image holds each animation's representative frame (`chapter_animations.still_frame`); `chapter_animations` says which rows an
 * animation covers. A panel is animated when its box overlaps those rows enough, decided here every
 * time and never stored, so a moved box or a re-chunk needs no bookkeeping.
 */

export interface AnimationRows {
  top: number
  height: number
}

/** Most frames a panel keeps. Longer animations are thinned evenly (delays summed), so the loop keeps its length. */
export const MAX_PANEL_FRAMES = 120

/** Browsers show a GIF delay of 0–10 ms as 100 ms; the video and the editor follow them. */
export function frameDelayMs(delay: number | undefined): number {
  return !delay || delay <= 10 ? 100 : delay
}

/**
 * The animations a panel plays: each whose rows inside the panel are at least a quarter of the smaller of the two
 * (a small GIF inside a tall panel counts, a panel grazing a GIF's edge does not). A panel can hold several; they all
 * play, on one timeline (`combineLoops`).
 */
export function animationsForPanel<A extends AnimationRows>(
  panel: { bboxY1: number | null; bboxY2: number | null },
  animations: readonly A[],
): A[] {
  if (panel.bboxY1 === null || panel.bboxY2 === null) return []
  const y1 = panel.bboxY1
  const y2 = panel.bboxY2
  return animations.filter((a) => {
    const overlap = Math.min(y2, a.top + a.height) - Math.max(y1, a.top)
    return overlap > 0 && overlap * 4 >= Math.min(y2 - y1, a.height)
  })
}

/**
 * Several looping animations as one sequence of frames, over one loop of the longest. Each output frame names the
 * source frame of every animation (`indices[k][a]`) and lasts until the next change in any of them. A shorter loop
 * restarts inside it (and is cut where the longest ends). Over `max` frames, neighbours merge (`thinFrames`).
 */
export function combineLoops(
  delaysPerAnimation: readonly (readonly number[])[],
  max = MAX_PANEL_FRAMES,
): { indices: number[][]; delaysMs: number[] } {
  const loops = delaysPerAnimation.map((d) => d.reduce((sum, x) => sum + x, 0))
  const length = Math.max(0, ...loops)
  if (!delaysPerAnimation.length || length <= 0) return { indices: [], delaysMs: [] }
  const starts = new Set<number>([0])
  delaysPerAnimation.forEach((delays, a) => {
    if (loops[a] <= 0) return
    for (let t = 0, k = 0; t < length; t += delays[k], k = (k + 1) % delays.length) starts.add(t)
  })
  const times = [...starts].sort((x, y) => x - y)
  const all = times.map((t, i) => ({
    indices: delaysPerAnimation.map((delays) => frameAt(t, delays)),
    delayMs: (times[i + 1] ?? length) - t,
  }))
  const kept = thinFrames(
    all.map((f) => f.delayMs),
    max,
  )
  return { indices: kept.map((k) => all[k.index].indices), delaysMs: kept.map((k) => k.delayMs) }
}

/** Which source frames to keep and how long each shows: every frame, or `max` evenly spaced ones carrying the dropped delays. */
export function thinFrames(delaysMs: readonly number[], max = MAX_PANEL_FRAMES): Array<{ index: number; delayMs: number }> {
  const n = delaysMs.length
  if (n <= max) return delaysMs.map((delayMs, index) => ({ index, delayMs }))
  const out: Array<{ index: number; delayMs: number }> = []
  for (let k = 0; k < max; k++) {
    const start = Math.floor((k * n) / max)
    const end = Math.floor(((k + 1) * n) / max)
    let delayMs = 0
    for (let i = start; i < end; i++) delayMs += delaysMs[i]
    out.push({ index: start, delayMs })
  }
  return out
}

/** The frame showing `tMs` into a looping animation. The render and the editor monitor both call this. */
export function frameAt(tMs: number, delaysMs: readonly number[]): number {
  const total = delaysMs.reduce((sum, d) => sum + d, 0)
  if (total <= 0 || delaysMs.length === 0) return 0
  let t = ((tMs % total) + total) % total
  for (let i = 0; i < delaysMs.length; i++) {
    if (t < delaysMs[i]) return i
    t -= delaysMs[i]
  }
  return delaysMs.length - 1
}

/**
 * Up to `count` frame indices that show the motion, in order: `seed` (the frame already shown), then greedily the
 * frame farthest (by `distance`) from every frame picked so far. A static stretch adds nothing, so it is never
 * picked twice, and a loop that ends on its first frame doesn't spend a pick on the copy.
 */
export function pickKeyFrames(frameCount: number, count: number, distance: (a: number, b: number) => number, seed = 0): number[] {
  if (frameCount <= 0 || count <= 0 || seed < 0 || seed >= frameCount) return []
  const picked = new Set([seed])
  while (picked.size < Math.min(count, frameCount)) {
    let best = -1
    let bestScore = 0
    for (let i = 0; i < frameCount; i++) {
      if (picked.has(i)) continue
      let nearest = Infinity
      for (const p of picked) nearest = Math.min(nearest, distance(i, p))
      if (nearest > bestScore) {
        best = i
        bestScore = nearest
      }
    }
    if (best < 0) break
    picked.add(best)
  }
  return [...picked].sort((a, b) => a - b)
}

/** Index of the frame most unlike frame 0: what a still of the animation should show (a GIF often opens empty). */
export function representativeFrame(frameCount: number, distance: (a: number, b: number) => number): number {
  let best = 0
  let bestScore = 0
  for (let i = 1; i < frameCount; i++) {
    const d = distance(0, i)
    if (d > bestScore) {
      best = i
      bestScore = d
    }
  }
  return best
}

/**
 * The frames a clip of `durationS` shows, each with how long it stays: the animation looped from the clip's first
 * frame, exactly as `frameAt` reads it. The render writes this as an ffmpeg concat list.
 */
export function loopTimeline(delaysMs: readonly number[], durationS: number): Array<{ frame: number; durationS: number }> {
  const out: Array<{ frame: number; durationS: number }> = []
  if (!delaysMs.length || delaysMs.some((d) => d <= 0)) return out
  const endMs = durationS * 1000
  for (let t = 0, k = 0; t < endMs; t += delaysMs[k], k = (k + 1) % delaysMs.length)
    out.push({ frame: k, durationS: Math.min(delaysMs[k], endMs - t) / 1000 })
  return out
}
