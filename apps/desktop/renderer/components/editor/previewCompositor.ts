/**
 * The canvas backend for a SceneSpec — the editor's half of what
 * main/features/video/kenBurnsRender.ts does with sharp for the export.
 *
 * Every number comes from the scene (main/features/video/scene.ts); this file
 * only knows how to put those numbers on a canvas. Adding a background or a
 * transition means adding its `case` here and in the sharp backend — never
 * inventing geometry locally, which is what would let the monitor and the
 * export drift apart.
 *
 * The scene is laid out in the render's own frame (`scene.frame`) and multiplied by
 * `scale` on the way out, so half- and quarter-resolution playback is the same
 * picture with fewer pixels, never a different layout.
 */
import { backgroundOffsetY, type BackgroundSpec, type SceneFrame, type SceneSpec } from '~/features/video/scene'

type Source = ImageBitmap | HTMLImageElement

/**
 * How far a Gaussian visibly reaches. The blur is applied to a padded copy of
 * the image and the padding is then cropped off, so what falls outside the
 * frame is edge colour rather than transparency — libvips convolves with
 * copy-edge semantics, canvas with transparent-black, and without this the
 * backdrop picks up a dark vignette the export doesn't have. Measured on a real
 * panel: mean error against the sharp render fell from 6.5/255 to 3.7 and the
 * worst cell from 44 to 17, all of the removed error being at the frame edges.
 */
const BLUR_REACH = 3

function canvasOf(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w))
  c.height = Math.max(1, Math.round(h))
  return c
}

/** Extends a canvas by `pad` on every side, repeating its edge pixels outward. */
function replicateEdges(src: HTMLCanvasElement, pad: number): HTMLCanvasElement {
  const w = src.width
  const h = src.height
  const out = canvasOf(w + pad * 2, h + pad * 2)
  const ctx = out.getContext('2d')!
  ctx.drawImage(src, 0, 0, w, h, pad, pad, w, h)
  ctx.drawImage(src, 0, 0, w, 1, pad, 0, w, pad)
  ctx.drawImage(src, 0, h - 1, w, 1, pad, h + pad, w, pad)
  ctx.drawImage(src, 0, 0, 1, h, 0, pad, pad, h)
  ctx.drawImage(src, w - 1, 0, 1, h, w + pad, pad, pad, h)
  ctx.drawImage(src, 0, 0, 1, 1, 0, 0, pad, pad)
  ctx.drawImage(src, w - 1, 0, 1, 1, w + pad, 0, pad, pad)
  ctx.drawImage(src, 0, h - 1, 1, 1, 0, h + pad, pad, pad)
  ctx.drawImage(src, w - 1, h - 1, 1, 1, w + pad, h + pad, pad, pad)
  return out
}

/**
 * The background layer. Static for a whole clip — the export loops one still
 * image behind the moving panel — so callers build this once per clip and cache
 * it, never per frame.
 */
export function buildBackdrop(source: Source, scene: SceneSpec, scale: number): HTMLCanvasElement {
  const bg: BackgroundSpec = scene.background
  const w = scene.frame.width * scale
  const h = scene.frame.height * scale

  switch (bg.kind) {
    case 'blur-fill': {
      // Scale to the fill and take the same window the export extracts, at
      // the preview's own scale: the export blurs the full frame (sigma in frame
      // pixels), so sigma x scale here is the same picture.
      const small = canvasOf(scene.frame.width * scale, scene.frame.height * scale)
      const sctx = small.getContext('2d')!
      sctx.imageSmoothingQuality = 'high'
      sctx.fillStyle = '#000'
      sctx.fillRect(0, 0, small.width, small.height)
      sctx.drawImage(source, -bg.cropLeft * scale, backgroundOffsetY(bg) * scale, bg.fill.width * scale, bg.fill.height * scale)

      const sigma = bg.blurSigma * scale
      const pad = Math.ceil(sigma * BLUR_REACH)
      const padded = replicateEdges(small, pad)
      const blurred = canvasOf(padded.width, padded.height)
      const bctx = blurred.getContext('2d')!
      // ctx.filter works in the DESTINATION space: sigma is in this canvas's pixels.
      bctx.filter = `blur(${sigma}px)`
      bctx.drawImage(padded, 0, 0)

      const out = canvasOf(w, h)
      const ctx = out.getContext('2d')!
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(blurred, pad, pad, small.width, small.height, 0, 0, out.width, out.height)
      // ffmpeg's `linear(brightness, 0)` is out = in x brightness, which is
      // black composited at 1 - brightness.
      ctx.fillStyle = `rgba(0, 0, 0, ${1 - bg.brightness})`
      ctx.fillRect(0, 0, out.width, out.height)
      return out
    }
  }
}

export interface SceneDraw {
  scene: SceneSpec
  /** From `sampleScene(scene, t)` — where everything is at this instant. */
  frame: SceneFrame
  backdrop: HTMLCanvasElement | null
  source: Source
  scale: number
}

/** One composited frame: backdrop, (shadowed) panel at its pan/zoom, transition. */
export function drawScene(ctx: CanvasRenderingContext2D, d: SceneDraw): void {
  const w = Math.round(d.scene.frame.width * d.scale)
  const h = Math.round(d.scene.frame.height * d.scale)
  const { shadow } = d.scene.panel

  ctx.clearRect(0, 0, w, h)
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, w, h)
  if (d.backdrop) ctx.drawImage(d.backdrop, 0, 0, w, h)

  ctx.save()
  // The export's shadow lives on the panel's padded layer and is cut at that edge (kenBurnsRender), so the preview
  // clips to the same box, scaled with the zoom, instead of letting the blur spill further than the video's does.
  const zoom = d.frame.content.width / d.scene.panel.content.width
  const pad = shadow.pad * zoom * d.scale
  ctx.beginPath()
  ctx.rect(
    d.frame.content.x * d.scale - pad,
    d.frame.content.y * d.scale - pad,
    d.frame.content.width * d.scale + pad * 2,
    d.frame.content.height * d.scale + pad * 2,
  )
  ctx.clip()
  ctx.shadowColor = `rgba(0, 0, 0, ${shadow.alpha / 255})`
  // sharp blurs the shadow rectangle with sigma; canvas takes a blur "radius"
  // that reads about twice as tight, hence the doubling.
  ctx.shadowBlur = shadow.blur * d.scale * 2
  ctx.shadowOffsetX = shadow.offsetX * d.scale
  ctx.shadowOffsetY = shadow.offsetY * d.scale
  ctx.drawImage(
    d.source,
    d.frame.content.x * d.scale,
    d.frame.content.y * d.scale,
    d.frame.content.width * d.scale,
    d.frame.content.height * d.scale,
  )
  ctx.restore()

  if (d.frame.fade > 0) {
    ctx.globalAlpha = Math.min(1, d.frame.fade)
    ctx.fillStyle = d.frame.fadeColor
    ctx.fillRect(0, 0, w, h)
    ctx.globalAlpha = 1
  }
}
