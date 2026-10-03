/**
 * Panel geometry sent to the vision model.
 *
 * Width is the dimension that carries speech-bubble text and, crucially, the
 * bubble TAIL that says who is speaking. A square-box fit silently crushed it:
 * a 791x3692 panel reached the model at 110px wide, and dialogue attribution
 * was wrong as a result. These assert the shape of what actually gets sent.
 */
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { encodePanelImage } from '../../main/shared/llm/imageEncoding'

async function sent(w: number, h: number, maxPx?: number) {
  const path = `/tmp/panel-${w}x${h}-${maxPx ?? 'def'}.png`
  await sharp({ create: { width: w, height: h, channels: 3, background: '#888' } })
    .png()
    .toFile(path)
  const out = await encodePanelImage(path, maxPx)
  assert.ok(out, `encode failed for ${w}x${h}`)
  return out!
}

async function main() {
  // A tall strip keeps its full width — this is the regression that mattered.
  const tall = await sent(791, 3692)
  assert.equal(tall.sentWidth, 768, `a tall panel must keep full width, got ${tall.sentWidth}`)
  assert.ok(tall.sentHeight > 3000, 'and stay tall rather than being squashed')

  // The old square fit would have produced ~110px here.
  assert.ok(tall.sentWidth > 500, 'must not regress to a square-box fit')

  // A wide panel is still bounded by width.
  const wide = await sent(1600, 600)
  assert.equal(wide.sentWidth, 768)

  // An extreme strip is capped by the height backstop, so one panel cannot
  // explode into an unbounded number of image tiles.
  const extreme = await sent(800, 40000)
  assert.ok(extreme.sentHeight <= 768 * 8, `height backstop must apply, got ${extreme.sentHeight}`)
  assert.ok(extreme.sentWidth < 768, 'width scales down with it, preserving aspect ratio')

  // Smaller than the cap: never upscaled into detail that was never there.
  const small = await sent(300, 400)
  assert.equal(small.sentWidth, 300)
  assert.equal(small.sentHeight, 400)

  console.log('imageEncoding.check.ts: all assertions passed')
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
