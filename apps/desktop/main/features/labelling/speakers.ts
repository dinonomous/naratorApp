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

// --- harness proposals (docs/plans/desktop/26-agent-speakers.md) -----------------------------------------
// A connected harness (Codex, Claude Code) proposes labels over MCP. It sees numbered boxes (F1 faces, B1 bubbles,
// T1 free text) and answers with refs, never pixels; a box it draws is in 0-1000 of the picture, which survives any
// resize the harness does to the image. Proposals are checked here and stay out of `speaker_labels` until measured.

export type Norm = [number, number, number, number]
export type Ref = { ref: string; box: Box }
export type PanelRefs = { width: number; height: number; faces: Ref[]; bubbles: Ref[]; freeText: Ref[] }
export type ProposalInput = {
  drawn?: { ref: string; kind: 'bubble' | 'face'; box: Norm }[]
  bubbles: { bubble: string; speaker: string; thought?: boolean }[]
}

const readingOrder = (a: Box, b: Box) => a.y1 - b.y1 || a.x1 - b.x1

/** Numbers the boxes in reading order, so the read tool and the propose tool name the same box the same way. */
export function panelRefs(width: number, height: number, faces: Box[], bubbles: Box[], freeText: Box[]): PanelRefs {
  const named = (boxes: Box[], prefix: string) =>
    [...boxes].sort(readingOrder).map((box, i) => ({ ref: `${prefix}${i + 1}`, box: { x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2 } }))
  return { width, height, faces: named(faces, 'F'), bubbles: named(bubbles, 'B'), freeText: named(freeText, 'T') }
}

export const toNorm = (b: Box, w: number, h: number): Norm => [
  Math.round((b.x1 / w) * 1000),
  Math.round((b.y1 / h) * 1000),
  Math.round((b.x2 / w) * 1000),
  Math.round((b.y2 / h) * 1000),
]

const fromNorm = ([x1, y1, x2, y2]: Norm, w: number, h: number): Box => ({
  x1: Math.round((x1 * w) / 1000),
  y1: Math.round((y1 * h) / 1000),
  x2: Math.round((x2 * w) / 1000),
  y2: Math.round((y2 * h) / 1000),
})

/** The smallest box a harness may draw, in 0-1000 units per side. */
const MIN_DRAWN = 15

/**
 * Checks a proposal against the panel's boxes. Every detected bubble must be answered (a speaker, or 'unsure');
 * refs must exist; narration is never a thought; a drawn box must be inside the picture, not tiny, and not a box
 * that is already there. Returns every error at once so the harness fixes them in one go.
 */
export function checkProposal(input: ProposalInput, refs: PanelRefs): { errors: string[]; labels: StoredLabel[]; unsure: Box[] } {
  const errors: string[] = []
  const faces = new Map(refs.faces.map((r) => [r.ref, r.box]))
  const bubbles = new Map([...refs.bubbles, ...refs.freeText].map((r) => [r.ref, r.box]))
  for (const d of input.drawn ?? []) {
    const prefix = d.kind === 'bubble' ? 'NB' : 'NF'
    const into = d.kind === 'bubble' ? bubbles : faces
    const [x1, y1, x2, y2] = d.box
    if (!new RegExp(`^${prefix}\\d+$`).test(d.ref)) errors.push(`drawn ${d.kind} ${d.ref}: name it ${prefix}1, ${prefix}2, …`)
    else if (into.has(d.ref)) errors.push(`drawn ${d.ref}: the name is used twice`)
    else if (![x1, y1, x2, y2].every((v) => v >= 0 && v <= 1000) || x2 - x1 < MIN_DRAWN || y2 - y1 < MIN_DRAWN)
      errors.push(`drawn ${d.ref}: box must be [x1,y1,x2,y2] in 0-1000 with x2>x1 and y2>y1, at least ${MIN_DRAWN} each way`)
    else {
      const box = fromNorm(d.box, refs.width, refs.height)
      const dup = [...into].find(([, b]) => iou(b, box) >= 0.5)
      if (dup) errors.push(`drawn ${d.ref}: that is ${dup[0]}, which already has a box; use ${dup[0]}`)
      else into.set(d.ref, box)
    }
  }

  const labels: StoredLabel[] = []
  const unsure: Box[] = []
  const answered = new Set<string>()
  for (const { bubble, speaker, thought = false } of input.bubbles) {
    const b = bubbles.get(bubble)
    if (!b) {
      errors.push(`${bubble}: no such bubble (bubbles are B#, free text T#, ones you drew NB#)`)
      continue
    }
    if (answered.has(bubble)) errors.push(`${bubble}: answered twice; a bubble has one speaker`)
    answered.add(bubble)
    if (speaker === 'unsure') {
      unsure.push(b)
      continue
    }
    if (speaker === 'narration' && thought) errors.push(`${bubble}: narration is never a thought`)
    const f = faces.get(speaker)
    if (speaker !== 'offscreen' && speaker !== 'narration' && !f) {
      errors.push(`${bubble}: speaker "${speaker}" must be a face (F#, or NF# you drew), offscreen, narration or unsure`)
      continue
    }
    labels.push({
      bx1: b.x1,
      by1: b.y1,
      bx2: b.x2,
      by2: b.y2,
      speaker: f ? 'face' : (speaker as 'offscreen' | 'narration'),
      thought: speaker !== 'narration' && thought,
      fx1: f?.x1 ?? null,
      fy1: f?.y1 ?? null,
      fx2: f?.x2 ?? null,
      fy2: f?.y2 ?? null,
    })
  }
  const missing = refs.bubbles.filter((r) => !answered.has(r.ref)).map((r) => r.ref)
  if (missing.length) errors.push(`not answered: ${missing.join(', ')} (every B# needs a speaker or "unsure")`)
  return { errors, labels, unsure }
}

export type Outcome = 'correct' | 'wrong' | 'unsure' | 'missed'

const bubbleOf = (l: StoredLabel): Box => ({ x1: l.bx1, y1: l.by1, x2: l.bx2, y2: l.by2 })
const faceOf = (l: StoredLabel): Box | null =>
  l.fx1 === null || l.fy1 === null || l.fx2 === null || l.fy2 === null ? null : { x1: l.fx1, y1: l.fy1, x2: l.fx2, y2: l.fy2 }

/** Same speaker: same kind, and for a face the two face boxes overlap (IoU >= 0.5). Thought is scored apart. */
function sameSpeaker(a: StoredLabel, b: StoredLabel): boolean {
  if (a.speaker !== b.speaker) return false
  if (a.speaker !== 'face') return true
  const fa = faceOf(a)
  const fb = faceOf(b)
  return !!fa && !!fb && iou(fa, fb) >= 0.5
}

/** One human label against a proposal: found by bubble overlap, then judged. `thought` is null unless found. */
export function scoreLabel(human: StoredLabel, agent: StoredLabel[], unsure: Box[]): { outcome: Outcome; thoughtAgrees: boolean | null } {
  const hb = bubbleOf(human)
  const hit = agent.find((a) => iou(bubbleOf(a), hb) >= 0.5)
  if (hit) return { outcome: sameSpeaker(human, hit) ? 'correct' : 'wrong', thoughtAgrees: hit.thought === human.thought }
  return { outcome: unsure.some((u) => iou(u, hb) >= 0.5) ? 'unsure' : 'missed', thoughtAgrees: null }
}

/** The free baseline the harness must beat: `guess` (nearest detected face) for the human's bubble. */
export function baselineCorrect(human: StoredLabel, faces: Box[]): boolean {
  const g = guess(
    bubbleOf(human),
    faces.map((f, id) => ({ ...f, id })),
  )
  if (g.kind !== 'face') return human.speaker === 'offscreen'
  return human.speaker === 'face' && !!faceOf(human) && iou(faces[g.faceId!], faceOf(human)!) >= 0.5
}
