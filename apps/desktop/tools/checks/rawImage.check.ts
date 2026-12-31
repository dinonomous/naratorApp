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
import { cropRaw, packCHW, resizeBilinear, rotateRawImage, type RawImage } from '../../main/shared/media/rawImage'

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

// Clockwise quarter turns: dimensions swap on odd turns and every pixel lands in its rotated place.
{
  const cw = rotateRawImage(source, 1)
  assert.deepStrictEqual([cw.width, cw.height], [3, 4])
  for (let dy = 0; dy < cw.height; dy++) {
    for (let dx = 0; dx < cw.width; dx++) {
      const i = (dy * cw.width + dx) * 3
      assert.deepStrictEqual([cw.data[i], cw.data[i + 1]], [dy, 2 - dx], `90° CW pixel (${dx},${dy})`)
    }
  }
  assert.strictEqual(rotateRawImage(source, 0), source)
  assert.deepStrictEqual([...rotateRawImage(source, 4).data], [...source.data])
  const half = rotateRawImage(source, 2)
  assert.deepStrictEqual([half.width, half.height], [4, 3])
  assert.deepStrictEqual([...half.data], [...rotateRawImage(cw, 1).data], 'two 90° turns equal one 180° turn')
  const ccw = rotateRawImage(source, 3)
  assert.deepStrictEqual([ccw.width, ccw.height], [3, 4])
  assert.deepStrictEqual([...rotateRawImage(ccw, 1).data], [...source.data], 'three CW turns + one CW turn = original')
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

// resizeBilinear is cv2.resize INTER_LINEAR byte for byte. Expected bytes were dumped from cv2 (kenv python) for a
// 7x5 image with pixel (x*37 + y*11 + c*5) % 256: sharp antialiases a downscale and would differ on the 4x3 case.
{
  const src: RawImage = { data: Buffer.alloc(7 * 5 * 3), width: 7, height: 5, channels: 3 }
  for (let y = 0; y < 5; y++)
    for (let x = 0; x < 7; x++) for (let c = 0; c < 3; c++) src.data[(y * 7 + x) * 3 + c] = (x * 37 + y * 11 + c * 5) % 256
  const down = [
    17, 22, 27, 82, 87, 92, 147, 152, 157, 212, 217, 222, 36, 41, 46, 101, 106, 111, 165, 170, 175, 230, 235, 240, 54, 59, 64, 119, 124,
    129, 184, 188, 194, 142, 93, 98,
  ]
  const up = [
    0, 5, 10, 17, 22, 27, 40, 45, 50, 64, 69, 74, 87, 92, 97, 111, 116, 121, 134, 140, 144, 158, 163, 168, 182, 186, 192, 205, 210, 215,
    222, 227, 232, 4, 9, 14, 20, 25, 30, 44, 49, 54, 67, 72, 78, 91, 96, 101, 114, 120, 125, 138, 143, 148, 162, 167, 172, 185, 190, 195,
    209, 214, 219, 225, 231, 236, 10, 15, 20, 26, 31, 36, 50, 55, 60, 74, 79, 83, 97, 102, 107, 121, 126, 131, 144, 149, 154, 168, 173, 178,
    191, 196, 201, 215, 220, 225, 232, 237, 242, 16, 21, 26, 32, 37, 43, 56, 61, 66, 80, 85, 90, 103, 108, 113, 127, 132, 137, 150, 155,
    160, 174, 179, 184, 197, 202, 207, 221, 226, 231, 238, 243, 248, 22, 27, 32, 39, 44, 49, 62, 67, 72, 86, 91, 96, 109, 114, 119, 133,
    138, 143, 157, 162, 167, 180, 185, 190, 204, 209, 214, 227, 232, 237, 244, 249, 254, 28, 33, 38, 45, 50, 55, 68, 73, 78, 92, 97, 102,
    115, 120, 125, 139, 144, 149, 163, 168, 172, 186, 191, 196, 210, 215, 220, 233, 161, 166, 250, 113, 118, 34, 39, 44, 51, 56, 61, 74, 79,
    85, 98, 103, 108, 122, 126, 131, 145, 150, 155, 169, 174, 179, 192, 197, 202, 216, 221, 226, 224, 105, 110, 228, 5, 10, 40, 45, 50, 57,
    62, 67, 80, 86, 91, 104, 109, 114, 128, 133, 138, 151, 156, 161, 175, 180, 185, 198, 203, 208, 222, 227, 232, 152, 111, 116, 92, 11, 16,
    44, 49, 54, 61, 66, 71, 84, 89, 94, 108, 113, 118, 131, 136, 141, 155, 160, 165, 178, 184, 188, 202, 207, 212, 226, 230, 236, 109, 114,
    119, 10, 15, 20,
  ]
  assert.deepStrictEqual([...resizeBilinear(src, 4, 3).data], down, 'downscale 7x5 -> 4x3')
  assert.deepStrictEqual([...resizeBilinear(src, 11, 9).data], up, 'upscale 7x5 -> 11x9')
}

console.log('rawImage.check.ts OK')
