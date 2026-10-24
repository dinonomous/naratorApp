import { resizeBilinear, type RawImage } from '../shared/media/rawImage'

/**
 * Inpainting with LaMa, minus the session: which windows of the image the model is shown, and how
 * its answer is written back. The model call is injected, so tools/checks/lamaInpaint.check.ts runs
 * this with a stub.
 *
 * The export is fixed at 512x512, so the masked area is covered by SQUARE windows cut at the image's
 * own resolution wherever they fit. Two things that were tried and looked wrong on real panels:
 *  - squashing a wide, short window into the square (the fill smears along the stretched axis);
 *  - one window per connected blob of mask (neighbouring bubbles were each inpainted twice).
 */
export const LAMA_SIZE = 512

/** One forward pass: `image` is CHW RGB in 0-1, `mask` is 1 where to paint; both LAMA_SIZE square. Returns CHW RGB. */
export type LamaRun = (image: Float32Array, mask: Float32Array) => Promise<Float32Array>

interface Rect {
  x1: number
  y1: number
  x2: number
  y2: number
}

/**
 * Returns the image's pixels with every masked pixel repainted. `context` is how many pixels of
 * surrounding picture each masked region is shown with (CLEANING.lamaContext).
 */
export async function inpaint(image: RawImage, mask: Uint8Array, run: LamaRun, context: number): Promise<Buffer> {
  const { width: W, height: H } = image
  const out = Buffer.from(image.data)
  const todo = Uint8Array.from(mask)

  for (let first = todo.indexOf(1); first !== -1; first = todo.indexOf(1, first)) {
    const blob = blobBounds(todo, W, H, first)
    const side = Math.max(LAMA_SIZE, Math.max(blob.x2 - blob.x1, blob.y2 - blob.y1) + 2 * context)
    const left = windowStart((blob.x1 + blob.x2) / 2, side, W)
    const top = windowStart((blob.y1 + blob.y2) / 2, side, H)
    const painted = await paintWindow(out, todo, W, H, left, top, side, run)

    // Everything this window saw with enough picture around it is finished here, including other
    // blobs it happened to cover. What sits in its outer margin (unless that margin is the image's
    // own edge) is left for a window of its own. The blob the window was cut for is always inside.
    const margin = Math.floor(context / 2)
    const done: Rect = {
      x1: left <= 0 ? 0 : left + margin,
      y1: top <= 0 ? 0 : top + margin,
      x2: left + side >= W ? W : left + side - margin,
      y2: top + side >= H ? H : top + side - margin,
    }
    for (let y = done.y1; y < done.y2; y++)
      for (let x = done.x1; x < done.x2; x++) {
        const i = y * W + x
        if (!todo[i]) continue
        const p = ((y - top) * side + (x - left)) * 3
        out[i * 3] = painted[p]
        out[i * 3 + 1] = painted[p + 1]
        out[i * 3 + 2] = painted[p + 2]
        todo[i] = 0
      }
  }
  return out
}

/** Bounding box of the 4-connected blob of set pixels containing `start`. */
function blobBounds(todo: Uint8Array, W: number, H: number, start: number): Rect {
  const seen = new Set<number>([start])
  const queue = [start]
  const box: Rect = { x1: W, y1: H, x2: 0, y2: 0 }
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head]
    const x = i % W
    const y = (i - x) / W
    box.x1 = Math.min(box.x1, x)
    box.y1 = Math.min(box.y1, y)
    box.x2 = Math.max(box.x2, x + 1)
    box.y2 = Math.max(box.y2, y + 1)
    for (const next of [x > 0 ? i - 1 : -1, x + 1 < W ? i + 1 : -1, y > 0 ? i - W : -1, y + 1 < H ? i + W : -1])
      if (next >= 0 && todo[next] && !seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
  }
  return box
}

/** Where a window of `side` centred on `centre` starts: slid inside the image when it fits, centred over it (overhanging both ends) when it does not. */
function windowStart(centre: number, side: number, extent: number): number {
  if (side >= extent) return Math.floor((extent - side) / 2)
  return Math.min(extent - side, Math.max(0, Math.round(centre - side / 2)))
}

/** Runs the model on one square window of `out` and returns its answer at the window's own size (RGB, side x side). */
async function paintWindow(
  out: Buffer,
  todo: Uint8Array,
  W: number,
  H: number,
  left: number,
  top: number,
  side: number,
  run: LamaRun,
): Promise<Buffer> {
  // Pixels the window overhangs the image by repeat the nearest edge pixel, and are never masked.
  const tile = Buffer.allocUnsafe(side * side * 3)
  const tileMask = new Uint8Array(side * side)
  for (let y = 0; y < side; y++) {
    const sy = Math.min(H - 1, Math.max(0, top + y))
    for (let x = 0; x < side; x++) {
      const sx = Math.min(W - 1, Math.max(0, left + x))
      out.copy(tile, (y * side + x) * 3, (sy * W + sx) * 3, (sy * W + sx) * 3 + 3)
      if (sy === top + y && sx === left + x) tileMask[y * side + x] = todo[sy * W + sx]
    }
  }

  const S = LAMA_SIZE
  const small = side === S ? tile : resizeBilinear({ data: tile, width: side, height: side, channels: 3 }, S, S).data
  const pixels = new Float32Array(3 * S * S)
  const hole = new Float32Array(S * S)
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const i = y * S + x
      for (let c = 0; c < 3; c++) pixels[c * S * S + i] = small[i * 3 + c] / 255
      hole[i] =
        tileMask[Math.min(side - 1, Math.floor(((y + 0.5) * side) / S)) * side + Math.min(side - 1, Math.floor(((x + 0.5) * side) / S))]
    }

  const answer = await run(pixels, hole)
  // Exports differ on the output range (0-1 or 0-255); the data says which.
  let peak = 0
  for (let i = 0; i < answer.length; i += 97) peak = Math.max(peak, answer[i])
  const scale = peak > 2 ? 1 : 255
  const painted = Buffer.allocUnsafe(S * S * 3)
  for (let i = 0; i < S * S; i++)
    for (let c = 0; c < 3; c++) painted[i * 3 + c] = Math.max(0, Math.min(255, Math.round(answer[c * S * S + i] * scale)))
  return side === S ? painted : resizeBilinear({ data: painted, width: S, height: S, channels: 3 }, side, side).data
}
