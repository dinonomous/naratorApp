/**
 * Self-check for the raw-pixel helpers the cast pipeline moves images through.
 * No sharp, no ONNX, no DB — plain typed-array work under tsc + node.
 *
 * Both of these fail silently rather than loudly if they're wrong: a crop off by
 * one row still produces a plausible face image, and a CHW pack that transposes
 * or mis-scales still produces a plausible-looking embedding. The models just
 * quietly get worse.
 */
import assert from 'assert'
import { cropRaw, packCHW, type RawImage } from '../../main/shared/media/rawImage'

/** 4x3 RGB image whose every pixel encodes its own (x, y): [x, y, 0]. */
const source: RawImage = (() => {
  const width = 4
  const height = 3
  const data = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data[(y * width + x) * 3] = x
      data[(y * width + x) * 3 + 1] = y
    }
  }
  return { data, width, height, channels: 3 }
})()

// A crop lands on exactly the requested pixels, with the right stride.
{
  const crop = cropRaw(source, { left: 1, top: 1, width: 2, height: 2 })!
  assert.deepStrictEqual([crop.width, crop.height], [2, 2])
  assert.deepStrictEqual([...crop.data], [1, 1, 0, 2, 1, 0, 1, 2, 0, 2, 2, 0])
}

// Boxes that overshoot are clamped, not thrown or wrapped onto the next row.
{
  const crop = cropRaw(source, { left: 3, top: 2, width: 10, height: 10 })!
  assert.deepStrictEqual([crop.width, crop.height], [1, 1])
  assert.deepStrictEqual([...crop.data], [3, 2, 0])

  assert.strictEqual(cropRaw(source, { left: 4, top: 0, width: 2, height: 2 }), null)
  assert.strictEqual(cropRaw(source, { left: 0, top: 0, width: 0, height: 2 }), null)
}

// Negative origins clamp to zero rather than reading behind the buffer.
{
  const crop = cropRaw(source, { left: -5, top: -5, width: 2, height: 2 })!
  assert.deepStrictEqual([...crop.data], [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0])
}

// packCHW: interleaved HWC in, planar CHW out, scaled to 0..1.
{
  const packed = packCHW(source)
  const plane = source.width * source.height
  assert.strictEqual(packed.length, 3 * plane)
  // Red plane is the x coordinate, green plane the y, blue plane all zero.
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      const i = y * source.width + x
      assert.ok(Math.abs(packed[i] - x / 255) < 1e-6, `R at ${x},${y}`)
      assert.ok(Math.abs(packed[plane + i] - y / 255) < 1e-6, `G at ${x},${y}`)
      assert.strictEqual(packed[2 * plane + i], 0)
    }
  }
}

// Per-channel mean/std normalization is applied to the right plane, in order.
{
  const packed = packCHW(source, [0.1, 0.2, 0.3], [2, 4, 8])
  const plane = source.width * source.height
  assert.ok(Math.abs(packed[0] - (0 / 255 - 0.1) / 2) < 1e-6)
  assert.ok(Math.abs(packed[plane] - (0 / 255 - 0.2) / 4) < 1e-6)
  assert.ok(Math.abs(packed[2 * plane] - (0 / 255 - 0.3) / 8) < 1e-6)
}

console.log('rawImage.check.ts OK')
