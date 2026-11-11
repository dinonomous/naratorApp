/**
 * The video watermark (plan 21): one app-wide setting, burned into every panel clip. Import-free, so the
 * renderer value-imports it and the Settings preview places the mark with the same `markBox` the export uses.
 *
 * Defaults come from the placement research in plan 21, in git history: top-right (clear of
 * YouTube's own bottom-right watermark, the captions and the player controls), 60% opacity, EBU 5% margin.
 */
import { LANDSCAPE, type VideoFrame } from './kenBurnsGeometry'

export const WATERMARK_POSITIONS = [
  'top-left',
  'top-center',
  'top-right',
  'middle-left',
  'center',
  'middle-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
] as const
export type WatermarkPosition = (typeof WATERMARK_POSITIONS)[number]

export interface WatermarkSettings {
  enabled: boolean
  kind: 'image' | 'text'
  imageAssetId: string | null
  text: string
  textColor: string
  position: WatermarkPosition
  /** Mark height, % of frame height. */
  size: number
  opacity: number
  /** % of each frame dimension, from the anchored edges. */
  margin: number
}

export const TEXT_MAX = 40
export const SIZE_RANGE = [2, 20] as const
export const OPACITY_RANGE = [0.1, 1] as const
export const MARGIN_RANGE = [0, 10] as const
/** A long wordmark or line of text is shrunk to this share of the frame width. */
const MAX_WIDTH_SHARE = 0.35

export const DEFAULT_SIZE = { image: 7, text: 4 } as const

/** Text is drawn at this size, padded for its shadow, then scaled to `size`; the preview lays it out the same way. */
export const TEXT_RENDER_PX = 160
export const TEXT_SHADOW_BLUR = 6
export const TEXT_PAD = TEXT_SHADOW_BLUR * 3

export const DEFAULT_WATERMARK: WatermarkSettings = {
  enabled: false,
  kind: 'image',
  imageAssetId: null,
  text: '',
  textColor: '#ffffff',
  position: 'top-right',
  size: DEFAULT_SIZE.image,
  opacity: 0.6,
  margin: 5,
}

/** Shown under the position grid: why a spot is a poor default. */
export const POSITION_WARNINGS: Partial<Record<WatermarkPosition, string>> = {
  'bottom-center': 'YouTube captions sit here.',
  center: 'Covers the art in every clip.',
  'bottom-right': "YouTube's own channel watermark and the player controls sit here.",
}

const clamp = (v: unknown, [lo, hi]: readonly [number, number], fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback

/** Every stored or submitted value passes through here, so a hand-edited row can't reach the render. */
export function normalizeWatermark(raw: unknown): WatermarkSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof WatermarkSettings, unknown>>
  const d = DEFAULT_WATERMARK
  return {
    enabled: r.enabled === true,
    kind: r.kind === 'text' ? 'text' : 'image',
    imageAssetId: typeof r.imageAssetId === 'string' && r.imageAssetId ? r.imageAssetId : null,
    text: typeof r.text === 'string' ? r.text.replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX) : '',
    textColor: typeof r.textColor === 'string' && /^#[0-9a-f]{6}$/i.test(r.textColor) ? r.textColor.toLowerCase() : d.textColor,
    position: WATERMARK_POSITIONS.includes(r.position as WatermarkPosition) ? (r.position as WatermarkPosition) : d.position,
    size: clamp(r.size, SIZE_RANGE, d.size),
    opacity: clamp(r.opacity, OPACITY_RANGE, d.opacity),
    margin: clamp(r.margin, MARGIN_RANGE, d.margin),
  }
}

/** Why an enabled mark can't be rendered, or null. Save and the render both wait for null. */
export function watermarkProblem(s: WatermarkSettings): string | null {
  if (!s.enabled) return null
  if (s.kind === 'image' && !s.imageAssetId) return 'Pick a watermark image, or switch to text.'
  if (s.kind === 'text' && !s.text) return 'Type the watermark text, or switch to an image.'
  return null
}

const even = (n: number) => 2 * Math.round(n / 2)

/**
 * Where the mark sits in the output frame, given its natural pixel size. Height from `size` (a share of the frame's
 * SHORT side, so a mark is the same size in a long video and a short), width from the aspect ratio (capped), position
 * from the anchor + margin. Even x/y/w/h: yuv420 chroma is 2×2.
 */
export function markBox(
  s: WatermarkSettings,
  naturalW: number,
  naturalH: number,
  frame: VideoFrame = LANDSCAPE,
): { x: number; y: number; w: number; h: number } {
  const { width: frameW, height: frameH } = frame
  let h = (s.size / 100) * Math.min(frameW, frameH)
  let w = (naturalW / Math.max(1, naturalH)) * h
  const maxW = MAX_WIDTH_SHARE * frameW
  if (w > maxW) {
    h *= maxW / w
    w = maxW
  }
  w = Math.max(2, even(w))
  h = Math.max(2, even(h))
  const mx = (s.margin / 100) * frameW
  const my = (s.margin / 100) * frameH
  const [row, col] = s.position === 'center' ? ['middle', 'center'] : s.position.split('-')
  const x = col === 'left' ? mx : col === 'right' ? frameW - mx - w : (frameW - w) / 2
  const y = row === 'top' ? my : row === 'bottom' ? frameH - my - h : (frameH - h) / 2
  return { x: even(x), y: even(y), w, h }
}

/** Which mark a video carries. '' = none. Stored per chapter video so a changed setting shows as out of date. */
export function watermarkKey(s: WatermarkSettings): string {
  if (!s.enabled || watermarkProblem(s)) return ''
  const what = s.kind === 'image' ? `img:${s.imageAssetId}` : `txt:${s.text}:${s.textColor}`
  return `${what}|${s.position}|${s.size}|${s.opacity}|${s.margin}`
}

/** User text goes into Pango markup; this is the escape that keeps it text. */
export function escapeMarkup(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}
