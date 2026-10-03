/**
 * Face-tag overlay. Every invariant is "the model can actually read it": a
 * label off-canvas, clipped, or 2px tall still occludes art while telling the
 * model nothing — worse than no tag.
 */
import assert from 'assert'
import { buildFaceTagSvg, panelFacesToTags, type FaceTag } from '../../main/shared/media/panelAnnotate'

const tag = (o: Partial<FaceTag> = {}): FaceTag => ({ x1: 0.2, y1: 0.2, x2: 0.5, y2: 0.5, label: 'davina', ...o })

// Nothing to draw -> nothing composited, so the caller can skip a whole encode pass.
assert.strictEqual(buildFaceTagSvg(512, 512, []), null)
assert.strictEqual(buildFaceTagSvg(0, 512, [tag()]), null)
// A degenerate box contributes nothing, and if it's the only one the result is null.
assert.strictEqual(buildFaceTagSvg(512, 512, [tag({ x1: 0.5, x2: 0.5 })]), null)

// Normalized coords scale to the output size, not the panel's.
{
  const svg = buildFaceTagSvg(400, 800, [tag({ x1: 0.25, y1: 0.5, x2: 0.75, y2: 0.75 })])!
  assert.ok(svg.includes('width="400" height="800"'), 'svg must match the output size')
  assert.ok(svg.includes('x="100.0"'), '0.25 * 400 = 100')
  assert.ok(svg.includes('y="400.0"'), '0.5 * 800 = 400')
  assert.ok(svg.includes('width="200.0"'), '(0.75-0.25) * 400 = 200')
}

// The name is present and legible-sized. The floor matters: at 512px a 2%
// height would be ~11px, but on a short panel it must not collapse further.
{
  const big = buildFaceTagSvg(512, 512, [tag()])!
  assert.ok(big.includes('>davina<'))
  const small = buildFaceTagSvg(64, 64, [tag()])!
  const size = Number(/font-size="(\d+)"/.exec(small)![1])
  assert.ok(size >= 10, `font floor not applied (got ${size})`)
}

// A box at the bottom edge flips its label above, instead of drawing it past
// the canvas where nothing would see it.
{
  const svg = buildFaceTagSvg(512, 512, [tag({ y1: 0.9, y2: 1.0 })])!
  const labelY = Number(/<rect x="[\d.]+" y="([\d.]+)"[^>]*fill="#00E5A0"\/>/.exec(svg)![1])
  assert.ok(labelY < 0.9 * 512, `label should flip above the box, got y=${labelY}`)
}

// Label plate never starts off the left edge or runs past the right one.
{
  const left = buildFaceTagSvg(512, 512, [tag({ x1: 0, x2: 0.05, label: 'a very long character name' })])!
  const xs = [...left.matchAll(/<rect x="([-\d.]+)"/g)].map((m) => Number(m[1]))
  assert.ok(
    xs.every((x) => x >= 0),
    `no rect may start off-canvas, got ${xs}`,
  )

  const right = buildFaceTagSvg(512, 512, [tag({ x1: 0.95, x2: 1, label: 'a very long character name' })])!
  const plate = /<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"[^>]*fill="#00E5A0"/.exec(right)!
  assert.ok(Number(plate[1]) + Number(plate[2]) <= 512.5, 'label plate must stay inside the canvas')
}

// Boxes outside 0..1 are clamped rather than drawn into nowhere.
{
  const svg = buildFaceTagSvg(512, 512, [tag({ x1: -0.5, y1: -0.5, x2: 1.5, y2: 1.5 })])!
  assert.ok(svg.includes('x="0.0"') && svg.includes('width="512.0"'))
}

// A name containing markup can't break out of the SVG.
{
  const svg = buildFaceTagSvg(512, 512, [tag({ label: 'A & B <script>' })])!
  assert.ok(!svg.includes('<script>'), 'label must be escaped')
  assert.ok(svg.includes('A &amp; B &lt;script&gt;'))
}

// panelFacesToTags: local pixel space -> normalized, unnamed faces dropped.
{
  const panel = { bboxX1: 0, bboxY1: 0, bboxX2: 200, bboxY2: 100 }
  const tags = panelFacesToTags(panel, [
    { x1: 20, y1: 10, x2: 60, y2: 50, name: 'davina' },
    { x1: 0, y1: 0, x2: 10, y2: 10, name: null },
  ])
  assert.deepEqual(tags, [{ x1: 0.1, y1: 0.1, x2: 0.3, y2: 0.5, label: 'davina' }])
  assert.deepEqual(panelFacesToTags({ bboxX1: 0, bboxY1: 0, bboxX2: 0, bboxY2: 0 }, []), [])
}

console.log('panelAnnotate.check.ts OK')
