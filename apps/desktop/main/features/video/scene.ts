/**
 * The scene spec — the one description of what a clip looks like, and the only
 * place its movement, background and transition are decided. Two renderers
 * consume it and nothing else:
 *
 *   ffmpeg/sharp  {kenBurnsRender,videoRender}.ts                  (the export)
 *   canvas        renderer/components/editor/previewCompositor.ts  (the monitor)
 *
 * They differ only in HOW they put pixels down; WHAT they draw is this file's
 * answer, so the preview cannot disagree with the export. tools/checks/scene.check.ts
 * evaluates both sides and compares. Video generation stays independent — swap
 * ffmpeg and the monitor is unaffected.
 *
 * Extending it (no alternatives are implemented yet): `BackgroundSpec` and
 * `TransitionSpec` are unions with one member each. Add a variant, add its case
 * to `sampleScene`/`sceneExpr` if it animates, and to each backend's
 * `switch (background.kind)`. Animated properties are `Track`s, which work in
 * both backends for free — that is the point of the primitive.
 */
import { FPS, OUT_H, OUT_W, ZOOM_RANGES, computeKenBurnsGeometry } from './kenBurnsGeometry'
import type { VideoEffect } from './effects'

// ── The animation primitive ────────────────────────────────────────────────

type Easing = 'ease-in-out' | 'linear' | 'ease-out'

/** One scalar moving across a clip's whole duration. */
export interface Track {
  from: number
  to: number
  ease: Easing
}

export const track = (from: number, to: number, ease: Easing = 'ease-in-out'): Track => ({
  from,
  to,
  ease,
})

/** Constant value — a Track that doesn't move, so callers never special-case it. */
const still = (value: number): Track => ({ from: value, to: value, ease: 'linear' })

/** Normalized 0..1 clip progress at `t`. */
function progressAt(duration: number, t: number): number {
  return duration <= 0 ? 0 : t / duration
}

function easeAt(ease: Easing, p: number): number {
  if (ease === 'linear') return p
  if (ease === 'ease-out') return 1 - (1 - p) * (1 - p)
  return p * p * (3 - 2 * p)
}

export function sampleTrack(tr: Track, duration: number, t: number): number {
  return tr.from + (tr.to - tr.from) * easeAt(tr.ease, progressAt(duration, t))
}

/**
 * The same value as an ffmpeg expression in `t`. ffmpeg evaluates these itself
 * per frame — treat the output as literal, not as arithmetic to re-derive.
 */
function easeExpr(ease: Easing, duration: number): string {
  if (duration <= 0) return '0'
  const p = `(t/${duration})`
  if (ease === 'linear') return p
  if (ease === 'ease-out') return `(1-(1-${p})*(1-${p}))`
  return `((${p})*(${p})*(3-2*(${p})))`
}

export function trackExpr(tr: Track, duration: number): string {
  return `(${tr.from}+(${tr.to - tr.from})*${easeExpr(tr.ease, duration)})`
}

// ── The spec ───────────────────────────────────────────────────────────────

/**
 * Fill the frame's width with the panel itself, blurred to a smear and darkened.
 * Static for the whole clip, which is why both backends build it once.
 */
interface BlurFillBackground {
  kind: 'blur-fill'
  /** Size the source is scaled to before cropping/padding, in frame pixels. */
  fill: { width: number; height: number }
  /** Rows trimmed off the top when the fill is taller than the frame. */
  cropTop: number
  /** Black bars added when the fill is shorter than the frame. */
  pad: { top: number; bottom: number }
  /**
   * Gaussian sigma in FRAME pixels (1920-wide). The export used to read as "blur at 1/12 size", but sharp keeps only
   * the last resize in a pipeline, so it always blurred at full size; this is what every published video has.
   */
  blurSigma: number
  /** Output multiplier, 0..1. */
  brightness: number
}

export type BackgroundSpec = BlurFillBackground

interface ShadowSpec {
  /** Transparent margin around the panel that the shadow spreads into. */
  pad: number
  blur: number
  offsetX: number
  offsetY: number
  /** 0..255. */
  alpha: number
}

/** The moving panel. `x`/`y` position the LAYER (panel + shadow padding) at zoom 1. */
export interface PanelSpec {
  content: { width: number; height: number }
  layer: { width: number; height: number }
  shadow: ShadowSpec
  zoom: Track
  x: Track
  y: Track
}

/** Fade up from black at the head of the clip. */
interface FadeFromBlackTransition {
  kind: 'fade-from-black'
  duration: number
}

type TransitionSpec = FadeFromBlackTransition

export interface SceneSpec {
  frame: { width: number; height: number; fps: number }
  duration: number
  background: BackgroundSpec
  panel: PanelSpec
  transition: TransitionSpec | null
}

/** What a clip has to say about itself for a scene to be built. `PlannedClip` satisfies it. */
export interface SceneClip {
  duration: number
  emotion: string
  direction: 'left-right' | 'right-left'
  zoomDirection: 'in' | 'out'
  crossfadeDur: number
  effect: VideoEffect
}

/** Emotion-independent zoom magnitude the explicit effects reuse — already tuned. */
const [, EFFECT_ZOOM_END] = ZOOM_RANGES.neutral

/** Panel/zoom tracks for every effect but 'auto', which keeps kenBurnsGeometry's own numbers. */
function effectTracks(
  effect: Exclude<VideoEffect, 'auto'>,
  geo: ReturnType<typeof computeKenBurnsGeometry>,
  direction: SceneClip['direction'],
): { zoom: Track; x: Track; y: Track } {
  const half = geo.panRange / 2
  const sweepX = direction === 'right-left' ? track(geo.baseX + half, geo.baseX - half) : track(geo.baseX - half, geo.baseX + half)
  const verticalY = geo.useVerticalPan ? track(0, OUT_H - geo.fgH) : still(geo.baseY)

  switch (effect) {
    case 'none':
      return { zoom: still(1), x: still(geo.baseX), y: still(geo.baseY) }
    case 'push-in':
      return { zoom: track(1, EFFECT_ZOOM_END), x: still(geo.baseX), y: still(geo.baseY) }
    case 'pull-back':
      return { zoom: track(EFFECT_ZOOM_END, 1), x: still(geo.baseX), y: still(geo.baseY) }
    case 'fast-slow-pullback':
      return { zoom: track(EFFECT_ZOOM_END, 1, 'ease-out'), x: still(geo.baseX), y: still(geo.baseY) }
    case 'sweep':
      return { zoom: still(1), x: sweepX, y: still(geo.baseY) }
    case 'vertical-pan':
      return { zoom: still(1), x: still(geo.baseX), y: verticalY }
  }
}

/**
 * The one function that decides how a panel is presented. Both renderers start
 * here; neither reads the emotion tables or the layout maths itself.
 */
export function buildScene(imgW: number, imgH: number, clip: SceneClip): SceneSpec {
  const geo = computeKenBurnsGeometry(imgW, imgH, clip.emotion, clip.zoomDirection)

  let zoom: Track
  let x: Track
  let y: Track
  if (clip.effect === 'auto') {
    const half = geo.panRange / 2
    x = clip.direction === 'right-left' ? track(geo.baseX + half, geo.baseX - half) : track(geo.baseX - half, geo.baseX + half)
    // A panel too tall for the frame rides down it; anything else is centred.
    y = geo.useVerticalPan ? track(0, OUT_H - geo.fgH) : still(geo.baseY)
    zoom = track(geo.zoomStart, geo.zoomEnd)
  } else {
    ;({ zoom, x, y } = effectTracks(clip.effect, geo, clip.direction))
  }

  return {
    frame: { width: OUT_W, height: OUT_H, fps: FPS },
    duration: clip.duration,
    background: {
      kind: 'blur-fill',
      fill: { width: geo.bgW, height: geo.bgH },
      cropTop: geo.bgCropTop,
      pad: { top: geo.bgPadTop, bottom: geo.bgPadBottom },
      blurSigma: 14,
      brightness: 0.45,
    },
    panel: {
      content: { width: geo.targetW, height: geo.targetH },
      layer: { width: geo.fgW, height: geo.fgH },
      shadow: {
        pad: geo.shadowPad,
        blur: geo.shadowBlur,
        offsetX: geo.shadowOffsetX,
        offsetY: geo.shadowOffsetY,
        alpha: geo.shadowAlpha,
      },
      zoom,
      x,
      y,
    },
    transition: clip.crossfadeDur > 0 ? { kind: 'fade-from-black', duration: clip.crossfadeDur } : null,
  }
}

/** Where the source sits vertically once cropped/padded, in frame pixels. */
export function backgroundOffsetY(background: BackgroundSpec): number {
  return background.pad.top - background.cropTop
}

// ── Backend 1: sampled numbers (the canvas monitor) ────────────────────────

export interface SceneFrame {
  /** The panel layer, shadow padding included. */
  layer: { x: number; y: number; width: number; height: number }
  /** The panel image itself, inset by the shadow padding at this zoom. */
  content: { x: number; y: number; width: number; height: number }
  zoom: number
  /** Black to composite over the frame: 1 at a fade's start, 0 once it's done. */
  fade: number
}

export function sampleScene(spec: SceneSpec, t: number): SceneFrame {
  const { panel, duration } = spec
  const zoom = sampleTrack(panel.zoom, duration, t)
  const width = panel.layer.width * zoom
  const height = panel.layer.height * zoom

  // Zooming grows the layer about its centre, so the top-left moves out by half
  // the growth — the same correction the ffmpeg overlay expression applies.
  const x = sampleTrack(panel.x, duration, t) - (width - panel.layer.width) / 2
  const y = sampleTrack(panel.y, duration, t) - (height - panel.layer.height) / 2

  const pad = panel.shadow.pad * zoom
  return {
    layer: { x, y, width, height },
    content: {
      x: x + pad,
      y: y + pad,
      width: panel.content.width * zoom,
      height: panel.content.height * zoom,
    },
    zoom,
    fade: sceneFade(spec, t),
  }
}

export function sceneFade(spec: SceneSpec, t: number): number {
  const tr = spec.transition
  if (!tr || tr.duration <= 0) return 0
  switch (tr.kind) {
    case 'fade-from-black':
      return t < tr.duration ? 1 - t / tr.duration : 0
  }
}

// ── Backend 2: ffmpeg expressions (the export) ─────────────────────────────

interface SceneExpr {
  /** Foreground `scale` w/h and `overlay` x/y, all expressions in `t`. */
  w: string
  h: string
  x: string
  y: string
}

export function sceneExpr(spec: SceneSpec): SceneExpr {
  const { panel, duration } = spec
  const zoom = trackExpr(panel.zoom, duration)
  const w = `(${panel.layer.width}*${zoom})`
  const h = `(${panel.layer.height}*${zoom})`
  return {
    w,
    h,
    x: `(${trackExpr(panel.x, duration)}-((${w}-${panel.layer.width})/2))`,
    y: `(${trackExpr(panel.y, duration)}-((${h}-${panel.layer.height})/2))`,
  }
}

/** The transition as an ffmpeg filter, or null when the clip has none. */
export function transitionFilter(spec: SceneSpec): string | null {
  const tr = spec.transition
  if (!tr || tr.duration <= 0) return null
  switch (tr.kind) {
    case 'fade-from-black':
      return `fade=t=in:st=0:d=${tr.duration}`
  }
}
