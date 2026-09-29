/**
 * Ken Burns LAYOUT — where the panel and its blurred backdrop sit in the
 * output frame, and how far they are allowed to move. Pure: no I/O, no Electron
 * import, so `VIDEO_OUT_W`/`VIDEO_OUT_H`/`VIDEO_FPS` are hardcoded rather than
 * read from config (same reason as main/shared/media/panelGeometry.ts).
 *
 * This answers "how big and where", once, for a still frame. Turning that into
 * something that MOVES — and into the two renderers' instructions — is scene.ts,
 * which is the only module that should call `computeKenBurnsGeometry`.
 */

export const OUT_W = 1920
export const OUT_H = 1080
export const FPS = 24
const LAYOUT_SCALE = OUT_H / 720.0

/** Exported so scene.ts's explicit effects can reuse the neutral magnitude. */
export const ZOOM_RANGES: Record<string, [number, number]> = {
  tension: [1.0, 1.04],
  hype: [1.0, 1.07],
  sadness: [1.02, 1.0],
  // Gentler push-in than neutral: leans toward the characters without the
  // tightening that reads as threat.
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
  // throws (the same gap the chunk stage hits) — so when the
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
