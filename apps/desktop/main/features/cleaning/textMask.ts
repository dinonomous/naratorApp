import { CLEANING } from './cleaning.config'

/**
 * Which pixels text removal paints out. Import-free: the worker supplies the detector's probability
 * map and castId's boxes, tools/checks/textMask.check.ts runs it bare.
 */
export interface TextMaskBox {
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface TextMaskInput {
  probability: Float32Array
  width: number
  height: number
  bubbles: TextMaskBox[]
  freeText: TextMaskBox[]
  faces: TextMaskBox[]
  /**
   * The recognizer's verdict on each unboxedGroups() entry, same order: does it read as lettering.
   * Missing (no recognizer available) = nothing reads, so only the rescue rule admits unboxed text.
   */
  readable?: boolean[]
}

interface Component {
  pixels: number[]
  box: TextMaskBox
  /** Mean detector probability over the region. */
  score: number
}

/** Unboxed candidates whose boxes nearly touch: the glyphs of one word, judged together. */
interface Group {
  members: Component[]
  box: TextMaskBox
  score: number
}

/**
 * Which pixels text removal paints out.
 *
 * Text inside a castId box is taken on the box's word. Anything else must be a confident, sizable
 * detector hit AND either read as lettering (`readable`, the worker's recognizer) or be big and
 * near-certain (the rescue rule: bold outlined SFX the recognizer can't read). The detector is a
 * document model and scores line art, cloth and fingers as high as lettering (0.7-0.95), which is
 * why confidence alone let ~157 false regions through on 244 real panels; this rule keeps ~37
 * while keeping ~92% of the real ones (eval 2026-10-15, docs in cleaning.config.ts).
 *
 * Then strokes: weaker pieces lying next to accepted text are its tails, dots and circles, and
 * join it. Regions are chosen before they are grown, each by its own capped radius, so a real
 * sound effect never bridges into a rejected face-shaped hit.
 */
export function textMask(input: TextMaskInput, cfg = CLEANING): Uint8Array {
  const { width: w, height: h } = input
  const { boxed, groups, weak } = analyse(input, cfg)
  const kept = [...boxed]
  groups.forEach((group, i) => {
    const side = Math.max(group.box.x2 - group.box.x1, group.box.y2 - group.box.y1)
    if (input.readable?.[i] || (group.score >= cfg.rescueScore && side >= cfg.rescueSide * w)) kept.push(...group.members)
  })

  const near = new Uint8Array(w * h)
  const joinRadius = Math.max(1, Math.round(cfg.joinNear * w))
  for (const c of kept) paintGrown(near, w, h, c.pixels, joinRadius)
  for (const c of weak) if (c.pixels.length >= cfg.joinMinPixels && c.pixels.some((i) => near[i])) kept.push(c)

  const out = new Uint8Array(w * h)
  for (const { box, pixels } of kept) {
    const short = Math.min(box.x2 - box.x1, box.y2 - box.y1)
    paintGrown(out, w, h, pixels, Math.max(1, Math.round(Math.max(cfg.growFrac * w, Math.min(cfg.growBySize * short, cfg.growCap * w)))))
  }

  // A final cut-out is a belt-and-braces guard against dilation reaching face pixels.
  for (const face of input.faces) {
    const dx = Math.round((face.x2 - face.x1) * cfg.faceCoreInset)
    const dy = Math.round((face.y2 - face.y1) * cfg.faceCoreInset)
    for (let y = Math.max(0, face.y1 + dy); y < Math.min(h, face.y2 - dy); y++) out.fill(0, y * w + Math.max(0, face.x1 + dx), y * w + Math.min(w, face.x2 - dx))
  }
  return out
}

/** The regions the worker's recognizer should read, in the order `readable` answers them. */
export function unboxedGroups(input: TextMaskInput, cfg = CLEANING): TextMaskBox[] {
  return analyse(input, cfg).groups.map((group) => group.box)
}

function analyse(input: TextMaskInput, cfg: typeof CLEANING): { boxed: Component[]; groups: Group[]; weak: Component[] } {
  const { width: w, height: h, probability } = input
  const minSide = cfg.unboxedMinSide * w
  const boxed: Component[] = []
  const strong: Component[] = []
  const weak: Component[] = []
  for (const c of componentsAbove(probability, w, h, cfg.detectorThreshold)) {
    if (faceOverlap(c.box, input.faces, cfg.faceCoreInset) >= cfg.faceOverlapFraction) continue
    const bw = c.box.x2 - c.box.x1
    const bh = c.box.y2 - c.box.y1
    if (overlaps(c.box, input.bubbles) || overlaps(c.box, input.freeText)) boxed.push(c)
    else if (c.score >= cfg.unboxedScore && bw >= minSide && bh >= minSide) strong.push(c)
    else weak.push(c)
  }

  const gap = cfg.groupGap * w
  let groups: Component[][] = []
  for (const c of strong) {
    const near = (d: Component) => c.box.x1 - gap < d.box.x2 && d.box.x1 - gap < c.box.x2 && c.box.y1 - gap < d.box.y2 && d.box.y1 - gap < c.box.y2
    const hit = groups.filter((g) => g.some(near))
    groups = [...groups.filter((g) => !hit.includes(g)), [c, ...hit.flat()]]
  }
  return {
    boxed,
    weak,
    groups: groups.map((members) => {
      const px = members.reduce((n, m) => n + m.pixels.length, 0)
      return {
        members,
        score: members.reduce((n, m) => n + m.score * m.pixels.length, 0) / px,
        box: {
          x1: Math.min(...members.map((m) => m.box.x1)),
          y1: Math.min(...members.map((m) => m.box.y1)),
          x2: Math.max(...members.map((m) => m.box.x2)),
          y2: Math.max(...members.map((m) => m.box.y2)),
        },
      }
    }),
  }
}

/** Every text region the detector found, as rectangles: what the reader turns into lines. */
export function textCandidateBoxes(probability: Float32Array, width: number, height: number, threshold = CLEANING.detectorThreshold): TextMaskBox[] {
  return componentsAbove(probability, width, height, threshold).map((component) => component.box)
}

/** Bounding-box overlap is intentional: facebubble rows are coarse semantic anchors, not masks. */
function overlaps(box: TextMaskBox, anchors: TextMaskBox[]): boolean {
  return anchors.some((anchor) => Math.max(0, Math.min(box.x2, anchor.x2) - Math.max(box.x1, anchor.x1)) * Math.max(0, Math.min(box.y2, anchor.y2) - Math.max(box.y1, anchor.y1)) > 0)
}

function faceOverlap(box: TextMaskBox, faces: TextMaskBox[], inset: number): number {
  const area = Math.max(1, (box.x2 - box.x1) * (box.y2 - box.y1))
  let covered = 0
  for (const face of faces) {
    const dx = Math.round((face.x2 - face.x1) * inset)
    const dy = Math.round((face.y2 - face.y1) * inset)
    covered += Math.max(0, Math.min(box.x2, face.x2 - dx) - Math.max(box.x1, face.x1 + dx)) * Math.max(0, Math.min(box.y2, face.y2 - dy) - Math.max(box.y1, face.y1 + dy))
  }
  return covered / area
}

function componentsAbove(probability: Float32Array, w: number, h: number, threshold: number): Component[] {
  const seen = new Uint8Array(probability.length)
  const out: Component[] = []
  const queue: number[] = []
  for (let first = 0; first < probability.length; first++) {
    if (seen[first] || probability[first] < threshold) continue
    seen[first] = 1
    queue.push(first)
    const pixels: number[] = []
    let x1 = w, y1 = h, x2 = 0, y2 = 0
    let sum = 0
    for (let head = 0; head < queue.length; head++) {
      const i = queue[head]
      pixels.push(i)
      sum += probability[i]
      const x = i % w
      const y = (i - x) / w
      x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x + 1); y2 = Math.max(y2, y + 1)
      const add = (next: number) => { if (!seen[next] && probability[next] >= threshold) { seen[next] = 1; queue.push(next) } }
      if (x > 0) add(i - 1)
      if (x + 1 < w) add(i + 1)
      if (y > 0) add(i - w)
      if (y + 1 < h) add(i + w)
    }
    queue.length = 0
    out.push({ pixels, box: { x1, y1, x2, y2 }, score: sum / pixels.length })
  }
  return out
}

/** Marks every pixel within `radius` of the region. Text regions are sparse, so drawing each disk is cheaper than a distance transform. */
function paintGrown(out: Uint8Array, w: number, h: number, pixels: number[], radius: number): void {
  const r2 = radius * radius
  for (const i of pixels) {
    const x = i % w
    const y = (i - x) / w
    for (let dy = -radius; dy <= radius; dy++) {
      const yy = y + dy
      if (yy < 0 || yy >= h) continue
      const dx = Math.floor(Math.sqrt(r2 - dy * dy))
      out.fill(1, yy * w + Math.max(0, x - dx), yy * w + Math.min(w, x + dx + 1))
    }
  }
}
