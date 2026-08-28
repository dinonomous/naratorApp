/**
 * SVG overlay tagging identified faces on a panel image for the vision model:
 * a box per face, name printed under it. Pure string building, no I/O.
 *
 * Coordinates are normalized 0..1 because the panel is downscaled before being
 * sent — an overlay drawn at native size shrinks with it, and a 6px label is
 * worse than no tag. imageEncoding.ts composites at the size actually sent.
 */

export interface FaceTag {
  /** Normalized 0..1, relative to the panel's own width/height. */
  x1: number
  y1: number
  x2: number
  y2: number
  label: string
}

interface PanelBbox {
  bboxX1: number | null
  bboxY1: number | null
  bboxX2: number | null
  bboxY2: number | null
}

interface NamedFaceBox {
  x1: number
  y1: number
  x2: number
  y2: number
  name: string | null
}

/** panel_faces rows (local pixel space) -> normalized FaceTag[], named faces only. */
export function panelFacesToTags(panel: PanelBbox, faces: NamedFaceBox[]): FaceTag[] {
  const w = (panel.bboxX2 ?? 0) - (panel.bboxX1 ?? 0)
  const h = (panel.bboxY2 ?? 0) - (panel.bboxY1 ?? 0)
  if (w <= 0 || h <= 0) return []

  return faces
    .filter((f): f is NamedFaceBox & { name: string } => !!f.name)
    .map((f) => ({ x1: f.x1 / w, y1: f.y1 / h, x2: f.x2 / w, y2: f.y2 / h, label: f.name }))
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
