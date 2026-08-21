import sharp from 'sharp'
import type { OverlayCopy } from '../llm/prompts/thumbnail'
import { THUMBNAIL_STYLES, type ThumbnailStyle } from '../llm/prompts/thumbnailStyles'

/**
 * Ported from `app/thumbnail/overlay.py` — bakes bold clickbait-style text +
 * arrow accents onto a generated thumbnail. PIL has no equivalent here;
 * sharp has no text-drawing API either, so this renders one SVG overlay
 * (text + arrow shapes) and composites it once via sharp/librsvg, rather
 * than PIL's per-label raster-layer-then-paste approach.
 *
 * That SVG approach is actually simpler than Python's for one thing: SVG
 * supports `transform="rotate(...)"` on text natively, so rotated labels
 * don't need PIL's rasterize-then-rotate-the-layer step — not a fidelity
 * loss, just a cleaner path to the same visual result.
 *
 * One real gap: PIL's `ImageDraw.textbbox` measures exact glyph metrics
 * before drawing, so `_fit_font` shrinks to an exact pixel width. Sharp/
 * librsvg exposes no text-measurement API, so `fitFontSize` below estimates
 * width from an empirical average glyph-advance ratio instead — an
 * approximation, not exact metrics. This is a purely cosmetic overlay, not a
 * data-correctness path (same category as the Ken Burns blur/Kokoro trim
 * approximations in Phases 7–8).
 */

const ACCENT = 'rgb(255,214,10)' // punchy gold-yellow, reads on almost any background
const STROKE = 'rgb(12,12,12)'
const SHADOW = 'rgba(0,0,0,0.588)' // 150/255

// Styles where the label points at a specific detail rather than just labeling a side.
const ARROW_STYLES = new Set<ThumbnailStyle>([
  'face_reveal',
  'secret_identity',
  'romantic_tension',
  'caught_off_guard',
])
const SPLIT_STYLES = new Set<ThumbnailStyle>(['before_after', 'vs_clash'])

const AVG_CHAR_WIDTH_RATIO = 0.62 // empirical, bold sans-serif, all caps

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function estimateTextWidth(text: string, fontSize: number): number {
  return text.length * fontSize * AVG_CHAR_WIDTH_RATIO
}

function fitFontSize(text: string, maxWidth: number, startSize: number, minSize = 24): number {
  let size = startSize
  while (size > minSize && estimateTextWidth(text, size) > maxWidth) size -= 4
  return Math.max(size, minSize)
}

function labelElement(
  text: string,
  cx: number,
  cy: number,
  maxWidth: number,
  baseSize: number,
  angle = 0,
): string {
  const clean = text.trim().toUpperCase()
  if (!clean) return ''
  const fontSize = fitFontSize(clean, maxWidth, baseSize)
  const strokeWidth = Math.max(3, Math.round(fontSize / 12))
  const escaped = escapeXml(clean)
  const transform = angle ? ` transform="rotate(${angle} ${cx} ${cy})"` : ''

  return `
    <text x="${cx + 4}" y="${cy + 6}" font-family="sans-serif" font-weight="700" font-size="${fontSize}"
          text-anchor="middle" dominant-baseline="middle" fill="${SHADOW}"${transform}>${escaped}</text>
    <text x="${cx}" y="${cy}" font-family="sans-serif" font-weight="700" font-size="${fontSize}"
          text-anchor="middle" dominant-baseline="middle" fill="${ACCENT}" stroke="${STROKE}"
          stroke-width="${strokeWidth}" paint-order="stroke fill"${transform}>${escaped}</text>`
}

function arrowElement(tip: [number, number], tail: [number, number], width: number): string {
  const [tx, ty] = tip
  const [fx, fy] = tail
  const ang = Math.atan2(ty - fy, tx - fx)
  const headLen = width * 3.0

  const shaftEnd: [number, number] = [
    tx - Math.cos(ang) * headLen * 0.85,
    ty - Math.sin(ang) * headLen * 0.85,
  ]
  const left: [number, number] = [tx - Math.cos(ang - 0.45) * headLen, ty - Math.sin(ang - 0.45) * headLen]
  const right: [number, number] = [tx - Math.cos(ang + 0.45) * headLen, ty - Math.sin(ang + 0.45) * headLen]
  const inset = width * 0.3
  const innerLeft: [number, number] = [left[0] + Math.cos(ang) * inset, left[1] + Math.sin(ang) * inset]
  const innerRight: [number, number] = [right[0] + Math.cos(ang) * inset, right[1] + Math.sin(ang) * inset]

  const pt = (p: [number, number]) => `${p[0]},${p[1]}`

  return `
    <line x1="${tail[0]}" y1="${tail[1]}" x2="${shaftEnd[0]}" y2="${shaftEnd[1]}" stroke="${STROKE}" stroke-width="${width + 6}" />
    <line x1="${tail[0]}" y1="${tail[1]}" x2="${shaftEnd[0]}" y2="${shaftEnd[1]}" stroke="${ACCENT}" stroke-width="${width}" />
    <polygon points="${pt(tip)} ${pt(left)} ${pt(right)}" fill="${STROKE}" />
    <polygon points="${pt(tip)} ${pt(innerLeft)} ${pt(innerRight)}" fill="${ACCENT}" />`
}

/**
 * Stamps a short badge ("PT 2") top-center on a COPY of an existing
 * thumbnail — for a chapter range's own thumbnail, which reuses the series'
 * already-generated art rather than spending another LLM + Pollinations call
 * per range. Reuses `labelElement` directly rather than routing through
 * `applyOverlay`: that function is gated on a style string picked by the
 * original thumbnail's AI compose step, which isn't persisted anywhere a
 * range could look it up, and a part badge doesn't need arrow accents or
 * split-style layout anyway — just the same stroke/shadow text rendering at
 * the position `applyOverlay` already uses for its `sub` label.
 */
export async function applyPartLabel(imageBuffer: Buffer, text: string): Promise<Buffer> {
  const clean = text.trim()
  if (!clean) return imageBuffer

  const meta = await sharp(imageBuffer).metadata()
  const w = meta.width ?? 1280
  const h = meta.height ?? 720
  const baseSize = Math.max(36, Math.floor(h / 9))

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${labelElement(
    clean,
    w * 0.5,
    h * 0.12,
    w * 0.6,
    Math.round(baseSize * 0.55),
  )}</svg>`
  const overlayPng = await sharp(Buffer.from(svg)).png().toBuffer()

  return sharp(imageBuffer)
    .composite([{ input: overlayPng, left: 0, top: 0 }])
    .removeAlpha()
    .png()
    .toBuffer()
}

/** Composites `overlayCopy` labels (+ an arrow accent for some styles) onto `imageBuffer`. */
export async function applyOverlay(
  imageBuffer: Buffer,
  style: string,
  overlayCopy: OverlayCopy,
): Promise<Buffer> {
  if (Object.values(overlayCopy).every((v) => !v)) return imageBuffer
  if (!(THUMBNAIL_STYLES as readonly string[]).includes(style)) return imageBuffer
  const styleEnum = style as ThumbnailStyle

  const meta = await sharp(imageBuffer).metadata()
  const w = meta.width ?? 1280
  const h = meta.height ?? 720
  const baseSize = Math.max(36, Math.floor(h / 9))

  const elements: string[] = []

  if (SPLIT_STYLES.has(styleEnum)) {
    const left = overlayCopy.left ?? ''
    const right = overlayCopy.right ?? ''
    if (left) elements.push(labelElement(left, w * 0.25, h * 0.86, w * 0.42, baseSize, -3))
    if (right) elements.push(labelElement(right, w * 0.75, h * 0.86, w * 0.42, baseSize, 3))
  } else {
    const main = overlayCopy.main ?? ''
    const sub = overlayCopy.sub ?? ''
    const hasArrow = ARROW_STYLES.has(styleEnum)
    if (main) {
      const cx = hasArrow ? w * 0.36 : w * 0.5
      const maxWidth = hasArrow ? w * 0.58 : w * 0.85
      elements.push(labelElement(main, cx, h * 0.87, maxWidth, baseSize, -2))
      if (hasArrow) {
        elements.push(arrowElement([w * 0.62, h * 0.66], [w * 0.86, h * 0.88], Math.max(10, w / 90)))
      }
    }
    if (sub) {
      elements.push(labelElement(sub, w * 0.5, h * 0.12, w * 0.6, Math.round(baseSize * 0.55)))
    }
  }

  if (elements.length === 0) return imageBuffer

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${elements.join('\n')}</svg>`
  const overlayPng = await sharp(Buffer.from(svg)).png().toBuffer()

  return sharp(imageBuffer)
    .composite([{ input: overlayPng, left: 0, top: 0 }])
    .removeAlpha()
    .png()
    .toBuffer()
}
