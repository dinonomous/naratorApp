/**
 * Pins the auto-framing rule (main/features/cast/framing.ts) on synthetic panels. A typecheck cannot see the
 * failures that matter: a crop that keeps a white margin or a frame line, a face sliced in half, a speech
 * bubble cut through its middle, an art strip squeezed into a ratio that loses most of it, or the crop chasing
 * a bubble's text instead of the action. Also prints the rule's cost on a webtoon-sized panel.
 */
import assert from 'node:assert/strict'
import { contentBox, frame, toGray, type FrameBox, type FramingConfig } from '../../main/features/cast/framing'
import { PRESETS } from '../../main/features/cast/framingPresets'

// The shipped defaults (castConfig.framing) — duplicated, not imported: config.ts reads electron.
const cfg: FramingConfig = {
  marginStd: 6,
  frameBand: 0.04,
  lineFrac: 0.9,
  lineTol: 12,
  lineThick: 0.012,
  cell: 16,
  minScale: 0.7,
  sizeSteps: 10,
  posStep: 0.05,
  wContent: 1,
  w169: 0.2,
  textOnlyFrac: 0.1,
  maxInBubble: 0.5,
  wFace: 0.25,
  wBubble: 0.5,
  wBlank: 0.8,
  blankThresh: 8,
  keepMin: 0,
  minFacePx: 32,
}

let seed = 12345
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

class Canvas {
  gray: Uint8Array
  constructor(
    readonly w: number,
    readonly h: number,
    fill = 255,
  ) {
    this.gray = new Uint8Array(w * h).fill(fill)
  }
  /** Smooth diagonal ramp: row std well above the margin threshold, but almost no edges (blank to the rule). */
  ramp(x1 = 0, y1 = 0, x2 = this.w, y2 = this.h): this {
    for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) this.gray[y * this.w + x] = 40 + Math.floor(((x + y) * 0.15) % 150)
    return this
  }
  noise(x1: number, y1: number, x2: number, y2: number, lo = 0, hi = 255): this {
    for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) this.gray[y * this.w + x] = lo + Math.floor(rnd() * (hi - lo + 1))
    return this
  }
  solid(x1: number, y1: number, x2: number, y2: number, v: number): this {
    for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) this.gray[y * this.w + x] = v
    return this
  }
  run(faces: FrameBox[] = [], bubbles: FrameBox[] = [], over: Partial<FramingConfig> = {}) {
    return frame({ width: this.w, height: this.h, gray: this.gray, faces, bubbles }, { ...cfg, ...over })
  }
}

const box = (x1: number, y1: number, x2: number, y2: number): FrameBox => ({ x1, y1, x2, y2 })
const ratioOf = ([x1, y1, x2, y2]: number[]) => (x2 - x1) / (y2 - y1)
const isPreset = (f: number[]) => PRESETS.some((p) => Math.abs(ratioOf(f) / p.ratio - 1) < 0.02)
const inside = (f: number[], b: FrameBox) => f[0] <= b.x1 && f[1] <= b.y1 && f[2] >= b.x2 && f[3] >= b.y2
const insideFrac = (f: number[], b: FrameBox) => {
  const w = Math.min(f[2], b.x2) - Math.max(f[0], b.x1)
  const h = Math.min(f[3], b.y2) - Math.max(f[1], b.y1)
  return w > 0 && h > 0 ? (w * h) / ((b.x2 - b.x1) * (b.y2 - b.y1)) : 0
}

// 1a. White margin + a 3px black frame line, art inside: both are outside the content box, and the crop.
{
  const c = new Canvas(700, 900).solid(20, 20, 680, 880, 0).noise(23, 23, 677, 877)
  assert.deepEqual(contentBox(c.gray, c.w, c.h, cfg), [23, 23, 677, 877])
  const f = c.run()
  assert.ok(f[0] >= 23 && f[1] >= 23 && f[2] <= 677 && f[3] <= 877, `frame ${f} leaves the content box`)
}
// 1b. A noisy margin the std rule cannot strip, with a solid coloured frame line inside the outer band.
{
  const c = new Canvas(600, 800).noise(0, 0, 600, 800, 60, 200).solid(20, 20, 580, 780, 90).noise(23, 23, 577, 777)
  assert.deepEqual(contentBox(c.gray, c.w, c.h, cfg), [23, 23, 577, 777])
}

// 2. One face on a smooth ground, with a busy patch around it: a preset ratio, face inside and near the centre.
{
  const c = new Canvas(700, 1000).ramp().noise(380, 270, 620, 530)
  const face = box(450, 340, 550, 460)
  const f = c.run([face])
  assert.ok(isPreset(f), `ratio ${ratioOf(f)} is not a preset`)
  assert.ok(inside(f, face))
  const off = Math.hypot((f[0] + f[2]) / 2 - 500, (f[1] + f[3]) / 2 - 400)
  assert.ok(off < 0.15 * Math.hypot(f[2] - f[0], f[3] - f[1]), `face ${off.toFixed(0)}px off the crop centre`)
}

// 3. A speech bubble beside the action is never half-cut: fully in or fully out.
{
  const bubble = box(640, 150, 930, 330)
  const c = new Canvas(1000, 600).ramp().noise(100, 150, 330, 450).noise(bubble.x1, bubble.y1, bubble.x2, bubble.y2)
  const f = c.run([], [bubble])
  const frac = insideFrac(f, bubble)
  assert.ok(frac < 0.05 || frac > 0.95, `bubble ${frac.toFixed(2)} inside ${f}`)
}

// 4. A face is never cut, even where cutting it would score better: the action is far left, the face far right.
{
  const face = box(900, 250, 980, 350)
  const c = new Canvas(1000, 600).ramp().noise(80, 150, 300, 450)
  // w169 off: the 16:9 prior would take the whole panel here, and this case is about the hard face rule.
  const without = c.run([], [], { w169: 0 })
  assert.ok(!inside(without, face), 'fixture: without the face the crop should leave it out')
  const f = c.run([face], [], { w169: 0 })
  assert.ok(inside(f, face), `face cut by ${f}`)
}
// ...but a crowd face under minFacePx may be cut.
{
  const speck = box(985, 290, 1000, 305)
  const c = new Canvas(1000, 600).ramp().noise(80, 150, 300, 450)
  assert.ok(!inside(c.run([speck], [], { w169: 0 }), speck))
}

// 5. A tall strip of busy art: still a preset ratio (the tall 9:16 keeps the most of it), not the strip's own shape.
// With the ratio break switched back on (keepMin 0.8) it is the content box, as it used to be.
{
  const c = new Canvas(640, 2440).noise(20, 20, 620, 2420)
  const f = c.run()
  assert.ok(Math.abs(ratioOf(f) / (9 / 16) - 1) < 0.02, `not 9:16: ${f}`)
  assert.deepEqual(c.run([], [], { keepMin: 0.8 }), [20, 20, 620, 2420])
}

// 5b. A white bubble at the top edge is not a border to cut at. The old rule took any near-solid row in the outer
// band for a frame line, ate down through the bubble's white, and started the content box inside the bubble.
{
  const bubble = box(100, 0, 700, 300)
  const c = new Canvas(800, 2400).noise(0, 0, 800, 2400).solid(bubble.x1, bubble.y1, bubble.x2, bubble.y2, 255).noise(250, 80, 550, 200)
  assert.deepEqual(contentBox(c.gray, c.w, c.h, cfg, [bubble]), [0, 0, 800, 2400])
}

// 5c. A panel border with a bubble drawn across most of it is still the border: the frame stops at it
// instead of sitting a few pixels above it in the gutter.
{
  const bubble = box(60, 0, 620, 260) // covers 70% of the border's length
  const c = new Canvas(800, 1600)
    .noise(0, 0, 800, 24, 235, 255) // a noisy gutter the margin rule cannot strip
    .solid(0, 24, 800, 28, 0) // the 4px border
    .noise(0, 28, 800, 1600)
    .solid(bubble.x1, bubble.y1, bubble.x2, bubble.y2, 255)
  assert.equal(contentBox(c.gray, c.w, c.h, cfg, [bubble])![1], 28)
  assert.ok(
    contentBox(c.gray, c.w, c.h, cfg)![1] < 28,
    'without the bubble box the hidden border is not found: the box stops in the gutter',
  )
  assert.ok(c.run([], [bubble])[1] >= 28)
}

// 5d. No frame edge runs through a bubble when sliding the frame clear is possible: an edge bubble top and bottom
// of a tall panel, each either wholly in the frame or wholly out.
{
  const top = box(100, 0, 700, 400)
  const bottom = box(100, 2600, 700, 2990)
  const face = box(280, 600, 720, 1100)
  const c = new Canvas(800, 3000)
    .noise(0, 0, 800, 3000)
    .solid(top.x1, top.y1, top.x2, top.y2, 255)
    .solid(bottom.x1, bottom.y1, bottom.x2, bottom.y2, 255)
  const f = c.run([face], [top, bottom])
  assert.ok(isPreset(f), `not a preset ratio: ${f}`)
  assert.ok(inside(f, face), `face cut by ${f}`)
  for (const b of [top, bottom]) {
    const share = insideFrac(f, b)
    assert.ok(share === 0 || share > 0.999, `bubble cut by ${f}: ${share.toFixed(2)} of it inside`)
  }
}

// 6. Faceless: the crop follows the busy blob, not the bubble's text on the other side.
{
  const bubble = box(700, 120, 950, 300)
  const c = new Canvas(1000, 600).ramp().noise(100, 200, 330, 480).noise(bubble.x1, bubble.y1, bubble.x2, bubble.y2)
  const f = c.run([], [bubble], { w169: 0 })
  assert.ok(f[0] <= 120 && f[2] >= 310 && f[1] <= 220 && f[3] >= 460, `blob not kept: ${f}`)
  assert.ok(insideFrac(f, bubble) < 0.05, `crop reaches the bubble: ${f}`)
}

// 6b. Text-only: a wide strip, white ground, one bubble full of lettering. The hand trims keep the white: a 16:9
// window of the whole panel centred on the bubble, not the lettering (what the content box would give).
{
  const bubble = box(300, 10, 560, 190)
  const c = new Canvas(800, 200).noise(330, 40, 530, 160, 0, 255)
  const f = c.run([], [bubble])
  assert.equal(f[1], 0)
  assert.equal(f[3], 200)
  assert.ok(Math.abs(ratioOf(f) - 16 / 9) < 0.02, `ratio ${ratioOf(f)}`)
  assert.ok(Math.abs((f[0] + f[2]) / 2 - 430) <= 1, `not centred on the bubble: ${f}`)
}

// 6c. A tall panel: the action is a 16:9 band in the middle with a face in it, an edge bubble above and one below.
// Not the whole tall panel (bubbles in), not a crop inside either bubble: a 16:9 band over the face.
{
  const top = box(100, 40, 700, 260)
  const bottom = box(100, 1740, 700, 1960)
  const face = box(330, 900, 470, 1040)
  const c = new Canvas(800, 2000)
    .ramp()
    .noise(0, 800, 800, 1250)
    .noise(top.x1, top.y1, top.x2, top.y2)
    .noise(bottom.x1, bottom.y1, bottom.x2, bottom.y2)
  const f = c.run([face], [top, bottom])
  assert.ok(Math.abs(ratioOf(f) / PRESETS[0].ratio - 1) < 0.02, `not 16:9: ${f} (${ratioOf(f).toFixed(2)})`)
  assert.ok(inside(f, face), `face cut by ${f}`)
  assert.ok(insideFrac(f, top) === 0 && insideFrac(f, bottom) === 0, `reaches a bubble: ${f}`)
}

// 7. A blank panel: the full panel.
assert.deepEqual(new Canvas(400, 600).run(), [0, 0, 400, 600])

// 8. toGray is PIL's L: hand-computed from the fixed-point formula (PIL 12.1: red 76, green 150, blue 29).
{
  const px = [255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 200, 30, 1, 1, 1, 255, 255, 255]
  assert.deepEqual([...toGray({ data: new Uint8Array(px), width: 6, height: 1, channels: 3 })], [76, 150, 29, 124, 1, 255])
}

// Timing on a webtoon-sized panel: busy art, 3 faces, 4 bubbles.
{
  const c = new Canvas(800, 1400).ramp().noise(60, 200, 480, 900).noise(300, 800, 760, 1300)
  const faces = [box(120, 300, 220, 420), box(400, 880, 480, 980), box(600, 900, 700, 1020)]
  const bubbles = [box(520, 100, 760, 220), box(60, 1000, 300, 1100), box(500, 600, 780, 700), box(40, 40, 200, 120)]
  const times: number[] = []
  for (let i = 0; i < 7; i++) {
    const t0 = performance.now()
    c.run(faces, bubbles)
    times.push(performance.now() - t0)
  }
  times.sort((a, b) => a - b)
  console.log(`framing 800x1400: median ${times[3].toFixed(1)} ms (min ${times[0].toFixed(1)}, max ${times[6].toFixed(1)})`)
  assert.ok(times[3] < 30, `framing too slow: ${times[3].toFixed(1)} ms`)
}

console.log('framing.check ok')
