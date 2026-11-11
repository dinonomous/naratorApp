import assert from 'node:assert/strict'
import { OUT_H, OUT_W, VERTICAL } from '../../main/features/video/kenBurnsGeometry'
import {
  DEFAULT_WATERMARK,
  WATERMARK_POSITIONS,
  escapeMarkup,
  markBox,
  normalizeWatermark,
  watermarkKey,
  watermarkProblem,
} from '../../main/features/video/watermark'

// Nothing stored = the default, and the default survives its own clamp.
assert.deepEqual(normalizeWatermark(undefined), DEFAULT_WATERMARK)
assert.deepEqual(normalizeWatermark(JSON.parse(JSON.stringify(DEFAULT_WATERMARK))), DEFAULT_WATERMARK)

// A hand-edited row is clamped, never trusted.
{
  const n = normalizeWatermark({
    enabled: 'yes',
    kind: 'gif',
    size: 99,
    opacity: -1,
    margin: NaN,
    position: 'left',
    textColor: 'red',
    text: `  a  b ${'x'.repeat(80)}`,
  })
  assert.equal(n.enabled, false)
  assert.equal(n.kind, 'image')
  assert.equal(n.size, 20)
  assert.equal(n.opacity, 0.1)
  assert.equal(n.margin, DEFAULT_WATERMARK.margin)
  assert.equal(n.position, 'top-right')
  assert.equal(n.textColor, '#ffffff')
  assert.ok(n.text.startsWith('a b x') && n.text.length === 40)
}

// An enabled mark needs something to draw.
assert.ok(watermarkProblem(normalizeWatermark({ enabled: true, kind: 'image' })))
assert.ok(watermarkProblem(normalizeWatermark({ enabled: true, kind: 'text', text: '   ' })))
assert.equal(watermarkProblem(normalizeWatermark({ enabled: true, kind: 'text', text: '@me' })), null)

// Every position lands inside the frame, on even pixels, honouring the margin on its anchored edges.
for (const position of WATERMARK_POSITIONS) {
  for (const [w, h] of [
    [150, 150],
    [4000, 100],
    [10, 400],
  ]) {
    const s = normalizeWatermark({ position, size: 7, margin: 5 })
    const b = markBox(s, w, h)
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= OUT_W && b.y + b.h <= OUT_H, `${position} ${w}x${h} inside`)
    for (const v of [b.x, b.y, b.w, b.h]) assert.equal(v % 2, 0, `${position} ${w}x${h} even`)
    assert.ok(b.w <= 0.35 * OUT_W + 2, `${position} ${w}x${h} width capped`)
    if (position.endsWith('left')) assert.equal(b.x, 96)
    if (position.endsWith('right')) assert.equal(OUT_W - b.x - b.w, 96)
    if (position.startsWith('top')) assert.equal(b.y, 54)
    if (position.startsWith('bottom')) assert.equal(OUT_H - b.y - b.h, 54)
  }
}
// The default logo: 7% of 1080 = 76 px (rounded to even), 96 px in from the right, 54 down.
assert.deepEqual(markBox(DEFAULT_WATERMARK, 150, 150), { x: 1748, y: 54, w: 76, h: 76 })
// A short's frame: the mark keeps its size (a share of the short side) and its corner.
{
  const b = markBox(DEFAULT_WATERMARK, 150, 150, VERTICAL)
  assert.equal(b.w, 76, 'same size as in the long video')
  assert.ok(b.x + b.w <= 1080 && b.y + b.h <= 1920, 'inside the vertical frame')
  assert.ok(b.x > 1080 / 2 && b.y < 1920 / 2, 'still top-right')
}

// The key: '' when off or unrenderable, stable, and changed by any field.
assert.equal(watermarkKey(DEFAULT_WATERMARK), '')
{
  const on = normalizeWatermark({ enabled: true, kind: 'text', text: '@me' })
  assert.equal(watermarkKey(on), watermarkKey(normalizeWatermark(JSON.parse(JSON.stringify(on)))))
  for (const change of [
    { text: '@you' },
    { opacity: 0.5 },
    { position: 'top-left' },
    { size: 8 },
    { margin: 3 },
    { textColor: '#000000' },
  ]) {
    assert.notEqual(watermarkKey(normalizeWatermark({ ...on, ...change })), watermarkKey(on), JSON.stringify(change))
  }
}

// User text stays text inside Pango markup.
assert.equal(escapeMarkup(`<b>Tom & "Jerry's"</b>`), '&lt;b&gt;Tom &amp; &quot;Jerry&apos;s&quot;&lt;/b&gt;')

console.log('watermark.check: ok')
