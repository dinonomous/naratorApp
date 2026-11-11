/**
 * Ken Burns LAYOUT — where the panel and its blurred backdrop sit in the
 * output frame, and how far they are allowed to move. Pure: no I/O, no Electron
 * import, so the frames are hardcoded rather than read from config (same reason
 * as main/shared/media/panelGeometry.ts).
 *
 * This answers "how big and where", once, for a still frame. Turning that into
 * something that MOVES — and into the two renderers' instructions — is scene.ts,
 * which is the only module that should call `computeKenBurnsGeometry`.
 */

/**
 * How a panel sits in a frame. `card`: the long video's panel on a shadow card, margins all round. `full-bleed`:
 * a short's panel at the frame's full width, no card, riding the frame when it is taller than the screen.
 */
export type FrameLayout = 'card' | 'full-bleed'

export interface VideoFrame {
  width: number
  height: number
  fps: number
  layout: FrameLayout
}

/** The long video, and everything built from it (recaps, ranges, the editor). */
export const LANDSCAPE: VideoFrame = { width: 1920, height: 1080, fps: 24, layout: 'card' }
/** Shorts / reels (plan 32). */
export const VERTICAL: VideoFrame = { width: 1080, height: 1920, fps: 30, layout: 'full-bleed' }

/** LANDSCAPE's numbers, for the code that only ever draws the long video's frame (editor canvases, end credits). */
export const OUT_W = LANDSCAPE.width
export const OUT_H = LANDSCAPE.height
export const FPS = LANDSCAPE.fps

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
  bgCropLeft: number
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

function zoomRange(emotion: string, zoomDirection: 'in' | 'out'): [number, number] {
  const [from, to] = ZOOM_RANGES[emotion] ?? ZOOM_RANGES.neutral
  return zoomDirection === 'out' ? [to, from] : [from, to]
}

export function computeKenBurnsGeometry(
  imgW: number,
  imgH: number,
  emotion: string,
  zoomDirection: 'in' | 'out',
  frame: VideoFrame = LANDSCAPE,
): KenBurnsGeometry {
  return frame.layout === 'full-bleed'
    ? fullBleedGeometry(imgW, imgH, emotion, zoomDirection, frame)
    : cardGeometry(imgW, imgH, emotion, zoomDirection, frame)
}

function cardGeometry(imgW: number, imgH: number, emotion: string, zoomDirection: 'in' | 'out', frame: VideoFrame): KenBurnsGeometry {
  const { width: frameW, height: frameH } = frame
  const layoutScale = frameH / 720.0
  const bgScale = frameW / imgW
  const bgW = frameW
  const bgH = Math.trunc(imgH * bgScale)
  // PIL's `.crop()` silently pads an out-of-bounds box; sharp's `.extract()`
  // throws (the same gap the chunk stage hits) — so when the
  // scaled background is shorter than the output frame, pad instead of
  // letting the extract fail.
  const bgCropTop = Math.max(0, Math.trunc((bgH - frameH) / 2))
  const bgPadTotal = Math.max(0, frameH - bgH)
  const bgPadTop = Math.ceil(bgPadTotal / 2)
  const bgPadBottom = bgPadTotal - bgPadTop

  const paddingY = Math.round(28 * layoutScale)
  let targetH = frameH - 2 * paddingY
  let scale = targetH / imgH
  let targetW = Math.trunc(imgW * scale)
  const maxW = frameW - Math.round(48 * layoutScale)
  if (targetW > maxW) {
    scale = maxW / imgW
    targetW = maxW
    targetH = Math.trunc(imgH * scale)
  }

  const tallRatio = imgH / Math.max(1, imgW)
  let useVerticalPan = false
  if (tallRatio >= 1.65) {
    const overflowCapH = Math.trunc(frameH * 1.18)
    const widthLimitedH = Math.trunc(maxW * tallRatio)
    const tallTargetH = Math.min(overflowCapH, widthLimitedH)
    if (tallTargetH > targetH) {
      targetH = tallTargetH
      targetW = Math.trunc(imgW * (targetH / imgH))
      useVerticalPan = targetH > frameH
    }
  }

  const shadowPad = 12
  const fgW = targetW + shadowPad * 2
  const fgH = targetH + shadowPad * 2

  const [zoomStart, zoomEnd] = zoomRange(emotion, zoomDirection)

  const panRange = Math.round(40 * layoutScale)
  const baseY = Math.trunc((frameH - fgH) / 2)
  const baseX = Math.trunc((frameW - fgW) / 2)

  return {
    bgW,
    bgH,
    bgCropTop,
    bgCropLeft: 0,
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

/**
 * The panel spans the frame's width with no card; a panel taller than the frame rides it (vertical pan), a shorter
 * one sits centred over the backdrop. The backdrop COVERS the frame (cropped both ways, never padded), because a
 * wide panel in a tall frame would otherwise leave black bars where the blur should be. No room to sweep sideways:
 * any horizontal move would show the backdrop's edge beside the panel.
 */
function fullBleedGeometry(imgW: number, imgH: number, emotion: string, zoomDirection: 'in' | 'out', frame: VideoFrame): KenBurnsGeometry {
  const { width: fw, height: fh } = frame
  const cover = Math.max(fw / imgW, fh / imgH)
  const bgW = Math.max(fw, Math.round(imgW * cover))
  const bgH = Math.max(fh, Math.round(imgH * cover))

  const targetW = fw
  const targetH = Math.max(1, Math.round(imgH * (fw / imgW)))
  const [zoomStart, zoomEnd] = zoomRange(emotion, zoomDirection)

  return {
    bgW,
    bgH,
    bgCropTop: Math.trunc((bgH - fh) / 2),
    bgCropLeft: Math.trunc((bgW - fw) / 2),
    bgPadTop: 0,
    bgPadBottom: 0,
    targetW,
    targetH,
    fgW: targetW,
    fgH: targetH,
    shadowPad: 0,
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    shadowAlpha: 0,
    baseX: 0,
    baseY: Math.trunc((fh - targetH) / 2),
    panRange: 0,
    zoomStart,
    zoomEnd,
    useVerticalPan: targetH > fh,
  }
}
