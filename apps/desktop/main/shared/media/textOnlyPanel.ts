/**
 * Is this panel nothing but lettering? A lone speech bubble, a caption card, a title plate.
 *
 * Those are read by OCR instead of the vision model (features/vision/textOnly.ts), get no auto
 * frame (features/cast/castIdentify.ts) and are never offered to narration's panel assigner, so
 * both callers must agree: one rule, here. Import-free (tools/checks/textOnly.check.ts).
 *
 * Tuned on 50 real no-face panels with text (4 chapters, 2 series), every one separated. A panel
 * passes when it has no face and EITHER
 *  - there is no room left for a drawing: no text-free band (above, below, between or beside the
 *    text boxes) is big enough to hold one. Caption text laid over a painted sky is this case; or
 *  - what lies outside the text boxes is one flat colour: a small bubble floating on the page.
 * Things that looked equivalent and are not:
 *  - box coverage: caption text over art covers 0.32-0.53 of its panel, hands holding a notebook
 *    0.26-0.44. The bands are what differ (text-only <= 0.24 of the width, drawn >= 0.38);
 *  - flat in luma: a black silhouette on a dark red wash is flat in luma, not in colour.
 */
export const TEXT_ONLY = {
  /** Tallest text-free band (above, below or between the boxes), over the panel WIDTH, that still cannot hold a drawing. */
  maxBand: 0.3,
  /** The same for the strip left or right of all the text. */
  maxSide: 0.25,
  /** A pixel outside the boxes is background when each of R, G, B is within this of that channel's median (0-255). */
  flatDelta: 16,
  /** Share of outside pixels that must be background. Under 1 because a bubble's outline pokes out of its box. */
  flatShare: 0.9,
}

interface Box {
  x1: number
  y1: number
  x2: number
  y2: number
}

export function isTextOnlyPanel(
  img: { data: Uint8Array; width: number; height: number; channels: number },
  faceCount: number,
  textBoxes: Box[],
  cfg = TEXT_ONLY,
): boolean {
  if (faceCount > 0 || textBoxes.length === 0) return false
  const { width: W, height: H, channels: C, data } = img
  const rows = [...textBoxes].sort((a, b) => a.y1 - b.y1)
  let band = rows[0].y1
  let end = rows[0].y2
  for (const b of rows) {
    band = Math.max(band, b.y1 - end)
    end = Math.max(end, b.y2)
  }
  band = Math.max(band, H - end)
  const side = Math.max(Math.min(...textBoxes.map((b) => b.x1)), W - Math.max(...textBoxes.map((b) => b.x2)))
  if (band <= cfg.maxBand * W && side <= cfg.maxSide * W) return true

  // ponytail: any gradient or textured backdrop fails this and costs one vision call, the safe side.
  // Greyscale (C < 3) is read as one channel three times.
  const at = (p: number, c: number) => data[p + (C < 3 ? 0 : c)]
  const outside: number[] = []
  for (let y = 0; y < H; y += 2)
    for (let x = 0; x < W; x += 2) if (!textBoxes.some((b) => x >= b.x1 && x < b.x2 && y >= b.y1 && y < b.y2)) outside.push((y * W + x) * C)
  if (outside.length === 0) return true
  const median = [0, 1, 2].map((c) => {
    const histogram = new Uint32Array(256)
    for (const p of outside) histogram[at(p, c)]++
    let v = 0
    for (let seen = 0; v < 255 && (seen += histogram[v]) * 2 < outside.length; v++);
    return v
  })
  const flat = outside.filter((p) => median.every((m, c) => Math.abs(at(p, c) - m) <= cfg.flatDelta)).length
  return flat / outside.length >= cfg.flatShare
}
