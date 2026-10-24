/**
 * Bubble -> speaker geometry for the label editor (docs/training/speaker-assignment.md). Pure and import-free: the
 * renderer value-imports it, tools/checks/speakers.check.ts runs it.
 */

export type Box = { x1: number; y1: number; x2: number; y2: number }
export type SpeakerKind = 'face' | 'offscreen' | 'narration'
/** One bubble's answer. `faceId` is set only for kind 'face'. `thought` = inner monologue, not said aloud (never with 'narration'). */
export type Speaker = { kind: SpeakerKind; faceId: number | null; thought: boolean }
export type StoredLabel = {
  bx1: number
  by1: number
  bx2: number
  by2: number
  speaker: SpeakerKind
  thought: boolean
  fx1: number | null
  fy1: number | null
  fx2: number | null
  fy2: number | null
}
type Tagged = Box & { id: number }

const area = (b: Box) => Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1)

export function iou(a: Box, b: Box): number {
  const i = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))
  const u = area(a) + area(b) - i
  return u > 0 ? i / u : 0
}

const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 })

/**
 * The first guess a person corrects: the face whose centre is closest to the bubble's. No model. On Manga109's
 * held-out books it is right for 79% of bubbles in multi-face panels and the trained head for 84% (run full4), and
 * both miss the same way: neither looks at where the tail points.
 */
export function nearestFace<F extends Tagged>(bubble: Box, faces: F[]): number | null {
  const c = centre(bubble)
  let best: number | null = null
  let bestD = Infinity
  for (const f of faces) {
    const fc = centre(f)
    const d = Math.hypot(fc.x - c.x, fc.y - c.y)
    if (d < bestD) [best, bestD] = [f.id, d]
  }
  return best
}

/**
 * Stored labels onto today's boxes. A label carries its own geometry, so it is matched by overlap: the detected
 * bubble it overlaps most (IoU >= 0.5), and for kind 'face' the detected face it overlaps most.
 *
 * A box with NO detection behind it is one a person drew (the detector missed a bubble, or the speaker's head is
 * turned away and was never a "face"). It comes back as a drawn box with a NEGATIVE id, so it can never be taken for
 * a `panel_bubbles` / `panel_faces` row. Two bubbles linked to the same drawn face share one box.
 */
export function resolveLabels<B extends Tagged, F extends Tagged>(
  labels: StoredLabel[],
  bubbles: B[],
  faces: F[],
): { saved: Map<number, Speaker>; drawnBubbles: Tagged[]; drawnFaces: Tagged[] } {
  const saved = new Map<number, Speaker>()
  const drawnBubbles: Tagged[] = []
  const drawnFaces: Tagged[] = []
  let next = -1
  const best = <T extends Tagged>(box: Box, among: T[]) => {
    let hit: T | null = null
    let top = 0.5
    for (const c of among) {
      const v = iou(box, c)
      if (v >= top) [hit, top] = [c, v]
    }
    return hit
  }
  const drawn = (box: Box, into: Tagged[]) => {
    const made = { id: next--, ...box }
    into.push(made)
    return made
  }
  for (const l of labels) {
    const bbox = { x1: l.bx1, y1: l.by1, x2: l.bx2, y2: l.by2 }
    const bubble = best(bbox, bubbles) ?? best(bbox, drawnBubbles) ?? drawn(bbox, drawnBubbles)
    if (saved.has(bubble.id)) continue
    if (l.speaker !== 'face' || l.fx1 === null || l.fy1 === null || l.fx2 === null || l.fy2 === null) {
      saved.set(bubble.id, {
        kind: l.speaker === 'face' ? 'offscreen' : l.speaker,
        faceId: null,
        thought: l.speaker !== 'narration' && l.thought,
      })
      continue
    }
    const fbox = { x1: l.fx1, y1: l.fy1, x2: l.fx2, y2: l.fy2 }
    const face = best(fbox, faces) ?? best(fbox, drawnFaces) ?? drawn(fbox, drawnFaces)
    saved.set(bubble.id, { kind: 'face', faceId: face.id, thought: l.thought })
  }
  return { saved, drawnBubbles, drawnFaces }
}

/** What the editor shows for a bubble with no label yet: the nearest face, or off-panel when no face was detected. */
export function guess<F extends Tagged>(bubble: Box, faces: F[]): Speaker {
  const faceId = nearestFace(bubble, faces)
  return faceId === null ? { kind: 'offscreen', faceId: null, thought: false } : { kind: 'face', faceId, thought: false }
}
