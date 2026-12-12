import sharp from 'sharp'
import { rawInput, type RawImage } from '../../shared/media/rawImage'
import type { BackgroundSpec, PanelSpec, SceneSpec } from './scene'

/**
 * The ffmpeg/sharp backend's still layers: the background it loops behind the
 * clip, and the foreground it pans and zooms. Every number here comes from the
 * SceneSpec, which the editor's canvas backend
 * (renderer/components/editor/previewCompositor.ts) draws from too — so the
 * two stay the same picture by construction.
 *
 * The pixel WORK is sharp's and is deliberately not shared: libvips resampling
 * and Chromium's are different implementations of the same intent, and this is
 * an aesthetic compositing step. Measured against the canvas backend on a real
 * panel, the two agree to a mean of ~4/255 per pixel — the residue is
 * libvips' true Gaussian against Chromium's three-box approximation.
 */

/**
 * The layers are written UNCOMPRESSED, not as PNG. They exist for exactly one
 * reason — to be handed straight back to ffmpeg as scratch — and ffmpeg re-reads
 * them once per output frame under `-loop 1`, so PNG costs a compress here and
 * ~100 decompressions there. Measured per clip: writing both layers 134ms as PNG
 * against 37ms as uncompressed TIFF, and the clip render 1.92s against 1.61s.
 * Output is bit-identical (SSIM 1.000000 over the whole clip) since both formats
 * are lossless; the only price is a larger scratch file, deleted moments later.
 */
const LAYER_FORMAT = { compression: 'none' } as const

/** Renders the background (blurred, darkened) and foreground (shadowed panel) layers to scratch files. */
export async function renderKenBurnsLayers(image: RawImage, scene: SceneSpec, bgOutPath: string, fgOutPath: string): Promise<void> {
  if (!image.width || !image.height) throw new Error('Ken Burns source image has no dimensions')

  // Drop alpha unconditionally, no compositing against a background color.
  const source = sharp(image.data, rawInput(image)).removeAlpha()
  // Stays raw all the way down. Both layers resample it immediately, so
  // encoding here would only be undone twice — and a bare `.toBuffer()` on a
  // raw pipeline returns headerless pixels that `sharp()` cannot re-open.
  const { data, info } = await source.raw().toBuffer({ resolveWithObject: true })
  const cropped: RawImage = { data, width: info.width, height: info.height, channels: info.channels }

  await renderBackgroundLayer(cropped, scene, bgOutPath)
  await renderForegroundLayer(cropped, scene.panel, fgOutPath)
}

/** Only the foreground layer: one per frame of an animated panel (plan 36); the background stays frame one's. */
export async function renderKenBurnsForeground(image: RawImage, scene: SceneSpec, fgOutPath: string): Promise<void> {
  const { data, info } = await sharp(image.data, rawInput(image)).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  await renderForegroundLayer({ data, width: info.width, height: info.height, channels: info.channels }, scene.panel, fgOutPath)
}

/** Draws `scene.background`. One `case` per BackgroundSpec kind — see scene.ts. */
async function renderBackgroundLayer(source: RawImage, scene: SceneSpec, outPath: string): Promise<void> {
  const bg: BackgroundSpec = scene.background
  const { width: frameW, height: frameH } = scene.frame

  switch (bg.kind) {
    case 'blur-fill': {
      let pipeline = sharp(source.data, rawInput(source)).resize(bg.fill.width, bg.fill.height, { fit: 'fill' })
      if (bg.pad.top > 0 || bg.pad.bottom > 0) {
        pipeline = pipeline.extend({
          top: bg.pad.top,
          bottom: bg.pad.bottom,
          left: 0,
          right: 0,
          background: { r: 0, g: 0, b: 0 },
        })
      }
      const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true })
      const resized: RawImage = { data, width: info.width, height: info.height, channels: info.channels }
      const cropTop = Math.min(Math.max(0, bg.cropTop), Math.max(0, resized.height - frameH))
      const cropLeft = Math.min(Math.max(0, bg.cropLeft), Math.max(0, resized.width - frameW))

      await sharp(resized.data, rawInput(resized))
        .extract({ left: cropLeft, top: cropTop, width: frameW, height: frameH })
        .blur(bg.blurSigma)
        .linear(bg.brightness, 0) // darken: output = input * brightness
        .tiff(LAYER_FORMAT)
        .toFile(outPath)
    }
  }
}

/** Resize the panel, then composite it over a blurred drop-shadow on a transparent canvas (none when full-bleed). */
async function renderForegroundLayer(source: RawImage, panel: PanelSpec, outPath: string): Promise<void> {
  const resize = sharp(source.data, rawInput(source)).resize(panel.content.width, panel.content.height, { fit: 'fill' })
  // No shadow (a full-bleed panel) means no padding either: the layer IS the resized panel.
  if (panel.shadow.alpha === 0 && panel.shadow.pad === 0) {
    await resize.ensureAlpha().tiff(LAYER_FORMAT).toFile(outPath)
    return
  }
  const panelResized = await resize.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const panelRaw = {
    input: panelResized.data,
    raw: { width: panelResized.info.width, height: panelResized.info.height, channels: 4 as const },
  }

  // A flat translucent rectangle — described to sharp rather than encoded to a
  // PNG just to be decoded again on the next line.
  const shadowBox = {
    input: {
      create: {
        width: panel.content.width,
        height: panel.content.height,
        channels: 4 as const,
        background: { r: 0, g: 0, b: 0, alpha: panel.shadow.alpha / 255 },
      },
    },
  }

  // One .composite() per pipeline: a second call replaces the first, which is how the shadow was silently lost.
  // So the shadow canvas is flattened to pixels first, then blurred, and the sharp panel goes on top of that.
  const shadowCanvas = await sharp({
    create: { width: panel.layer.width, height: panel.layer.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{ ...shadowBox, left: panel.shadow.pad + panel.shadow.offsetX, top: panel.shadow.pad + panel.shadow.offsetY }])
    .raw()
    .toBuffer({ resolveWithObject: true })
  await sharp(shadowCanvas.data, { raw: { width: shadowCanvas.info.width, height: shadowCanvas.info.height, channels: 4 } })
    .blur(panel.shadow.blur)
    .composite([{ ...panelRaw, left: panel.shadow.pad, top: panel.shadow.pad }])
    .tiff(LAYER_FORMAT)
    .toFile(outPath)
}
