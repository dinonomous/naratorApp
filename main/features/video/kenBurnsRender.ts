import sharp from 'sharp'
import { OUT_H, OUT_W, computeKenBurnsGeometry, cropFromTrimBbox, type KenBurnsGeometry, type TrimBbox } from './kenBurnsGeometry'

/**
 * sharp/libvips port of `_prepare_ken_burns_layers`'s pixel work (the
 * geometry itself lives in kenBurnsGeometry.ts). This is an aesthetic
 * compositing step, not a data-correctness one — sharp's blur/resize
 * kernels aren't byte-identical to PIL's, and that wasn't independently
 * verified pixel-for-pixel here (would require a Python install just to
 * diff images, which isn't worth the setup cost per standing guidance from
 * an earlier phase — see the same call made for Kokoro's silence trim in
 * Phase 7). The structural math (crop, resize targets, shadow/pan/zoom
 * parameters) is ported exactly; only the specific blur/resize algorithm
 * differs from PIL's.
 */

/** Renders the background (blurred, darkened) and foreground (shadowed panel) layers to PNG files. */
export async function renderKenBurnsLayers(
  imagePath: string,
  emotion: string,
  zoomDirection: 'in' | 'out',
  trimBbox: TrimBbox | null,
  bgOutPath: string,
  fgOutPath: string,
): Promise<KenBurnsGeometry> {
  const meta = await sharp(imagePath).metadata()
  let imgW = meta.width ?? 0
  let imgH = meta.height ?? 0
  if (!imgW || !imgH) throw new Error(`Could not read image dimensions: ${imagePath}`)

  // Python's `Image.open(...).convert("RGB")` — drop alpha unconditionally,
  // no compositing against a background color.
  let source = sharp(imagePath).removeAlpha()
  const crop = cropFromTrimBbox(imgW, imgH, trimBbox)
  if (crop) {
    source = source.extract(crop)
    imgW = crop.width
    imgH = crop.height
  }
  const sourceBuffer = await source.toBuffer()

  const geo = computeKenBurnsGeometry(imgW, imgH, emotion, zoomDirection)

  await renderBackgroundLayer(sourceBuffer, geo, bgOutPath)
  await renderForegroundLayer(sourceBuffer, geo, fgOutPath)

  return geo
}

/** Fill width, center-crop to the frame, heavy blur (cheap via downsample/upsample), darken. */
async function renderBackgroundLayer(
  sourceBuffer: Buffer,
  geo: KenBurnsGeometry,
  outPath: string,
): Promise<void> {
  let pipeline = sharp(sourceBuffer).resize(geo.bgW, geo.bgH, { fit: 'fill' })
  if (geo.bgPadTop > 0 || geo.bgPadBottom > 0) {
    pipeline = pipeline.extend({
      top: geo.bgPadTop,
      bottom: geo.bgPadBottom,
      left: 0,
      right: 0,
      background: { r: 0, g: 0, b: 0 },
    })
  }
  const resizedBuffer = await pipeline.toBuffer()
  const meta = await sharp(resizedBuffer).metadata()
  const resH = meta.height ?? OUT_H
  const cropTop = Math.min(Math.max(0, geo.bgCropTop), Math.max(0, resH - OUT_H))

  const framed = await sharp(resizedBuffer)
    .extract({ left: 0, top: cropTop, width: OUT_W, height: OUT_H })
    .toBuffer()

  await sharp(framed)
    .resize(Math.round(OUT_W / 12), Math.round(OUT_H / 12), { kernel: 'cubic', fit: 'fill' })
    .blur(14)
    .resize(OUT_W, OUT_H, { kernel: 'cubic', fit: 'fill' })
    .linear(0.45, 0) // darken: output = input * 0.45
    .png()
    .toFile(outPath)
}

/** Resize the panel, then composite it over a blurred drop-shadow on a transparent canvas. */
async function renderForegroundLayer(
  sourceBuffer: Buffer,
  geo: KenBurnsGeometry,
  outPath: string,
): Promise<void> {
  const panelResized = await sharp(sourceBuffer)
    .resize(geo.targetW, geo.targetH, { fit: 'fill' })
    .ensureAlpha()
    .toBuffer()

  const shadowBox = await sharp({
    create: {
      width: geo.targetW,
      height: geo.targetH,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: geo.shadowAlpha / 255 },
    },
  })
    .png()
    .toBuffer()

  await sharp({
    create: { width: geo.fgW, height: geo.fgH, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{ input: shadowBox, left: geo.shadowPad + geo.shadowOffsetX, top: geo.shadowPad + geo.shadowOffsetY }])
    .blur(geo.shadowBlur)
    .composite([{ input: panelResized, left: geo.shadowPad, top: geo.shadowPad }])
    .png()
    .toFile(outPath)
}
