/**
 * Builds the SVG overlay that tags identified faces directly on a panel image
 * before it goes to the vision model — a box round each face with the
 * character's name printed underneath.
 *
 * Pure string building, no I/O, so `panelAnnotate.check.ts` can run it under
 * plain tsc + node. The compositing itself lives in shared/llm/imageEncoding.ts,
 * which is the only place that knows the size the image is actually sent at.
 *
 * **Coordinates are normalized 0..1 on purpose.** The panel is downscaled to
 * `panelMaxPx` before being sent, so an overlay drawn at the panel's native
 * size would shrink with it — a 12px label on a 1000px-wide panel lands at
 * about 6px once it reaches 512px, which is unreadable and worse than no tag at
 * all. Normalized boxes let the caller draw at the final output size with a
 * font chosen for that size.
 */

export interface FaceTag {
  /** Normalized 0..1, relative to the panel's own width/height. */
  x1: number
  y1: number
  x2: number
  y2: number
  label: string
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

/**
 * Returns an SVG the size of the rendered image, or null when there is nothing
 * to draw. `width`/`height` must be the *output* dimensions, not the panel's.
 */
export function buildFaceTagSvg(width: number, height: number, tags: FaceTag[]): string | null {
  if (tags.length === 0 || width <= 0 || height <= 0) return null

  // Scale type with the image but keep a floor: below ~10px the label stops
  // being legible to the model, which defeats the point of drawing it.
  const fontSize = Math.max(10, Math.round(height * 0.022))
  const pad = Math.max(2, Math.round(fontSize * 0.25))
  const stroke = Math.max(2, Math.round(height * 0.003))

  const parts: string[] = []
  for (const tag of tags) {
    const x1 = clamp01(tag.x1) * width
    const y1 = clamp01(tag.y1) * height
    const x2 = clamp01(tag.x2) * width
    const y2 = clamp01(tag.y2) * height
    const w = x2 - x1
    const h = y2 - y1
    if (w <= 0 || h <= 0) continue

    // Roughly 0.6em per character is close enough for a background plate; being
    // a little wide is harmless, being narrow clips the name.
    const textW = tag.label.length * fontSize * 0.6 + pad * 2
    const textH = fontSize + pad * 2

    // Label sits under the box, centred, and flips above it when the box is at
    // the bottom edge — a tag rendered off-canvas is a tag the model never sees.
    const belowY = y2 + stroke
    const labelY = belowY + textH <= height ? belowY : Math.max(0, y1 - textH - stroke)
    const labelX = Math.min(Math.max(0, x1 + w / 2 - textW / 2), Math.max(0, width - textW))

    parts.push(
      `<rect x="${x1.toFixed(1)}" y="${y1.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" ` +
        `fill="none" stroke="#00E5A0" stroke-width="${stroke}"/>`,
      `<rect x="${labelX.toFixed(1)}" y="${labelY.toFixed(1)}" width="${textW.toFixed(1)}" height="${textH.toFixed(1)}" fill="#00E5A0"/>`,
      `<text x="${(labelX + textW / 2).toFixed(1)}" y="${(labelY + textH - pad * 1.2).toFixed(1)}" ` +
        `font-family="sans-serif" font-size="${fontSize}" font-weight="bold" text-anchor="middle" fill="#000000">` +
        `${esc(tag.label)}</text>`,
    )
  }

  if (parts.length === 0) return null
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${parts.join('')}</svg>`
}
