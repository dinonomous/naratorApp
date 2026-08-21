/**
 * Pure Ken Burns pan/zoom geometry — no I/O, no Electron import, ported from
 * `app/services/video_service.py`. Kept Electron-free deliberately (matches
 * main/shared/media/panelGeometry.ts's precedent): `VIDEO_OUT_W`/`VIDEO_OUT_H`/
 * `VIDEO_FPS` are plain module constants in Python too, not `Config.*`
 * tunables, so hardcoding them here isn't a fidelity gap.
 *
 * The ffmpeg expression strings this produces (`easeProgressExpr`,
 * `kenBurnsExpr`) are evaluated by ffmpeg's own per-frame expression
 * evaluator at render time — porting the exact string construction (not
 * re-deriving the math) is what makes the rendered output match Python's,
 * regardless of any host-language differences elsewhere in this file.
 */

export const OUT_W = 1920
export const OUT_H = 1080
export const FPS = 24
const LAYOUT_SCALE = OUT_H / 720.0

export interface TrimBbox {
  x1: number
  y1: number
  x2: number
  y2: number
}

/** Fractional (0..1) bbox -> integer crop region, clamped to stay inside the image. */
export function cropFromTrimBbox(
  imgW: number,
  imgH: number,
  trimBbox: TrimBbox | null,
): { left: number; top: number; width: number; height: number } | null {
  if (!trimBbox) return null
  const fx1 = Math.max(0, Math.min(imgW - 1, Math.trunc(trimBbox.x1 * imgW)))
  const fy1 = Math.max(0, Math.min(imgH - 1, Math.trunc(trimBbox.y1 * imgH)))
  const fx2 = Math.max(fx1 + 1, Math.min(imgW, Math.trunc(trimBbox.x2 * imgW)))
  const fy2 = Math.max(fy1 + 1, Math.min(imgH, Math.trunc(trimBbox.y2 * imgH)))
  return { left: fx1, top: fy1, width: fx2 - fx1, height: fy2 - fy1 }
}

const ZOOM_RANGES: Record<string, [number, number]> = {
  tension: [1.0, 1.04],
  hype: [1.0, 1.07],
  sadness: [1.02, 1.0],
  // Gentler push-in than neutral: leans toward the characters without the
  // tightening that reads as threat. Not in Python's table — see the
  // `warmth` note in narrationGuard.ts.
  warmth: [1.0, 1.025],
  neutral: [1.0, 1.03],
}

export interface KenBurnsGeometry {
  bgW: number
  bgH: number
  bgCropTop: number
  bgPadTop: number
  bgPadBottom: number
  targetW: number
  targetH: number
  fgW: number
  fgH: number
  shadowPad: number
  shadowBlur: number
  shadowOffsetX: number
  shadowOffsetY: number
  shadowAlpha: number
  baseX: number
  baseY: number
  panRange: number
  zoomStart: number
  zoomEnd: number
  useVerticalPan: boolean
}

/** Ported from `_prepare_ken_burns_layers` — everything except the actual pixel work. */
export function computeKenBurnsGeometry(
  imgW: number,
  imgH: number,
  emotion: string,
  zoomDirection: 'in' | 'out',
): KenBurnsGeometry {
  const bgScale = OUT_W / imgW
  const bgW = OUT_W
  const bgH = Math.trunc(imgH * bgScale)
  // PIL's `.crop()` silently pads an out-of-bounds box; sharp's `.extract()`
  // throws (same gap first hit in the chunk stage, Phase 4) — so when the
  // scaled background is shorter than the output frame, pad instead of
  // letting the extract fail.
  const bgCropTop = Math.max(0, Math.trunc((bgH - OUT_H) / 2))
  const bgPadTotal = Math.max(0, OUT_H - bgH)
  const bgPadTop = Math.ceil(bgPadTotal / 2)
  const bgPadBottom = bgPadTotal - bgPadTop

  const paddingY = Math.round(28 * LAYOUT_SCALE)
  let targetH = OUT_H - 2 * paddingY
  let scale = targetH / imgH
  let targetW = Math.trunc(imgW * scale)
  const maxW = OUT_W - Math.round(48 * LAYOUT_SCALE)
  if (targetW > maxW) {
    scale = maxW / imgW
    targetW = maxW
    targetH = Math.trunc(imgH * scale)
  }

  const tallRatio = imgH / Math.max(1, imgW)
  let useVerticalPan = false
  if (tallRatio >= 1.65) {
    const overflowCapH = Math.trunc(OUT_H * 1.18)
    const widthLimitedH = Math.trunc(maxW * tallRatio)
    const tallTargetH = Math.min(overflowCapH, widthLimitedH)
    if (tallTargetH > targetH) {
      targetH = tallTargetH
      targetW = Math.trunc(imgW * (targetH / imgH))
      useVerticalPan = targetH > OUT_H
    }
  }

  const shadowPad = 12
  const fgW = targetW + shadowPad * 2
  const fgH = targetH + shadowPad * 2

  let [zoomStart, zoomEnd] = ZOOM_RANGES[emotion] ?? ZOOM_RANGES.neutral
  if (zoomDirection === 'out') [zoomStart, zoomEnd] = [zoomEnd, zoomStart]

  const panRange = Math.round(40 * LAYOUT_SCALE)
  const baseY = Math.trunc((OUT_H - fgH) / 2)
  const baseX = Math.trunc((OUT_W - fgW) / 2)

  return {
    bgW,
    bgH,
    bgCropTop,
    bgPadTop,
    bgPadBottom,
    targetW,
    targetH,
    fgW,
    fgH,
    shadowPad,
    shadowBlur: 10,
    shadowOffsetX: 0,
    shadowOffsetY: 3,
    shadowAlpha: 125,
    baseX,
    baseY,
    panRange,
    zoomStart,
    zoomEnd,
    useVerticalPan,
  }
}

/** ffmpeg expression for `ease_in_out(t/duration)`, t = ffmpeg's per-frame time in seconds. */
export function easeProgressExpr(duration: number): string {
  if (duration <= 0) return '0'
  const pt = `(t/${duration})`
  return `((${pt})*(${pt})*(3-2*(${pt})))`
}

export interface KenBurnsExpr {
  w: string
  h: string
  x: string
  y: string
}

/** Translates the pan/zoom math into ffmpeg filter expressions (scale w/h, overlay x/y). */
export function kenBurnsExpr(
  geo: KenBurnsGeometry,
  direction: 'left-right' | 'right-left',
  duration: number,
): KenBurnsExpr {
  const { fgW, fgH, baseX, baseY, panRange, zoomStart, zoomEnd, useVerticalPan } = geo
  const progress = easeProgressExpr(duration)

  const zoom = `(${zoomStart}+(${zoomEnd - zoomStart})*${progress})`
  const zoomedW = `(${fgW}*${zoom})`
  const zoomedH = `(${fgH}*${zoom})`

  const offsetX =
    direction === 'right-left'
      ? `((${panRange}/2)-(${panRange}*${progress}))`
      : `(-(${panRange}/2)+(${panRange}*${progress}))`
  const currentX = `(${baseX}+${offsetX})`

  const currentY = useVerticalPan ? `(${OUT_H - fgH}*${progress})` : `${baseY}`

  const zoomOffsetX = `((${zoomedW}-${fgW})/2)`
  const zoomOffsetY = `((${zoomedH}-${fgH})/2)`

  return {
    w: zoomedW,
    h: zoomedH,
    x: `(${currentX}-${zoomOffsetX})`,
    y: `(${currentY}-${zoomOffsetY})`,
  }
}

/**
 * Ported from `get_transition`. Python returns `(crossfade_duration, hard_cut)`
 * but `hard_cut` is unconditionally `False` in every branch and the caller
 * discards it (`crossfade_dur, _ = get_transition(...)`) — dropped here as
 * dead output, not a behavior change. The `index` parameter Python also
 * takes is likewise unused inside the function body.
 */
export function getTransition(emotion: string): number {
  switch (emotion) {
    case 'hype':
      return 0.05
    case 'tension':
      return 0.12
    case 'sadness':
      return 0.22
    case 'warmth':
      return 0.25
    default:
      return 0.12
  }
}
