/**
 * Pins the windowing around LaMa (main/ml/lamaInpaint.ts) with a stub model: which pixels are
 * repainted, what the model is shown, and how many passes it costs. The model itself is not run;
 * a wrong window here shows up as smeared or half-cleaned panels, which no typecheck can see.
 */
import assert from 'node:assert/strict'
import { LAMA_SIZE, inpaint, type LamaRun } from '../../main/ml/lamaInpaint'

const S = LAMA_SIZE
const CONTEXT = 96

function image(W: number, H: number, grey = 200) {
  return { data: Buffer.alloc(W * H * 3, grey), width: W, height: H, channels: 3 }
}
function maskOf(W: number, H: number, rects: [number, number, number, number][]) {
  const mask = new Uint8Array(W * H)
  for (const [x1, y1, x2, y2] of rects) for (let y = y1; y < y2; y++) mask.fill(1, y * W + x1, y * W + x2)
  return mask
}
/** Paints every pixel `value` (0-255 range, as the real export answers) and records what it was shown. */
function stub(value: number) {
  const calls: { holes: number; shown: Float32Array }[] = []
  const run: LamaRun = async (pixels, hole) => {
    assert.equal(pixels.length, 3 * S * S)
    assert.equal(hole.length, S * S)
    calls.push({ holes: hole.reduce((n, v) => n + v, 0), shown: pixels })
    return new Float32Array(3 * S * S).fill(value)
  }
  return { run, calls }
}
const px = (buf: Buffer, W: number, x: number, y: number) => buf[(y * W + x) * 3]

async function main() {
  // Masked pixels take the model's answer, every other pixel is byte-identical, and the input is never touched.
  {
    const img = image(900, 700)
    const mask = maskOf(900, 700, [[400, 300, 460, 340]])
    const { run, calls } = stub(10)
    const out = await inpaint(img, mask, run, CONTEXT)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].holes, 60 * 40, 'a window cut at native resolution shows the mask pixel for pixel')
    assert.equal(px(out, 900, 430, 320), 10)
    assert.equal(px(out, 900, 399, 320), 200)
    assert.equal(px(out, 900, 430, 341), 200)
    assert.equal(px(img.data, 900, 430, 320), 200, 'the input buffer is not painted in place')
    assert.ok(Math.abs(calls[0].shown[0] - 200 / 255) < 1e-6, 'pixels are fed as 0-1')
  }

  // Two bubbles close together are finished by ONE pass; far apart they need one each.
  {
    const near = stub(10)
    await inpaint(
      image(900, 700),
      maskOf(900, 700, [
        [300, 300, 340, 330],
        [420, 300, 460, 330],
      ]),
      near.run,
      CONTEXT,
    )
    assert.equal(near.calls.length, 1)
    const far = stub(10)
    const out = await inpaint(
      image(800, 2400),
      maskOf(800, 2400, [
        [300, 100, 340, 130],
        [300, 2200, 340, 2230],
      ]),
      far.run,
      CONTEXT,
    )
    assert.equal(far.calls.length, 2)
    assert.equal(px(out, 800, 320, 2210), 10)
  }

  // A panel smaller than the model's window (a 260px-high caption strip) is padded, not squashed:
  // the hole keeps its true pixel count, and nothing outside the image is ever a hole.
  {
    const { run, calls } = stub(10)
    const out = await inpaint(image(798, 260), maskOf(798, 260, [[100, 80, 300, 180]]), run, CONTEXT)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].holes, 200 * 100)
    assert.equal(px(out, 798, 200, 130), 10)
    assert.equal(px(out, 798, 200, 79), 200)
  }

  // A region bigger than the window is shown scaled down, and still fully repainted.
  {
    const { run, calls } = stub(10)
    const W = 1400
    const out = await inpaint(image(W, 1400), maskOf(W, 1400, [[200, 200, 1200, 1100]]), run, CONTEXT)
    assert.equal(calls.length, 1)
    for (const [x, y] of [
      [200, 200],
      [1199, 1099],
      [700, 650],
    ])
      assert.equal(px(out, W, x, y), 10)
    assert.equal(px(out, W, 199, 650), 200)
  }

  // An export that answers in 0-1 instead of 0-255 is read correctly too.
  {
    const out = await inpaint(image(600, 600), maskOf(600, 600, [[290, 290, 310, 310]]), stub(0.5).run, CONTEXT)
    assert.equal(px(out, 600, 300, 300), 128)
  }

  console.log('lamaInpaint.check ok')
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})
