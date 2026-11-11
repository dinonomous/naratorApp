import path from 'path'
import { app } from 'electron'
import sharp from 'sharp'
import * as appSettingsRepo from '~/shared/db/repository/appSettings'
import { resolvePath, tmpFile } from '~/shared/storage'
import { LANDSCAPE, type VideoFrame } from './kenBurnsGeometry'
import {
  DEFAULT_WATERMARK,
  TEXT_PAD,
  TEXT_RENDER_PX,
  TEXT_SHADOW_BLUR,
  escapeMarkup,
  markBox,
  normalizeWatermark,
  watermarkProblem,
  type WatermarkSettings,
} from './watermark'

/**
 * The watermark's storage (one `app_settings` row — no series level, by the user's call) and its rasterization:
 * image or text both become one RGBA PNG with the opacity baked in, so ffmpeg only ever runs `overlay`. Text is
 * drawn by sharp, never ffmpeg's `drawtext`: we use the machine's ffmpeg, which may be built without freetype.
 */

export function appWatermark(): WatermarkSettings {
  const raw = appSettingsRepo.getSetting(appSettingsRepo.WATERMARK_SETTING_KEY)
  if (!raw) return DEFAULT_WATERMARK
  try {
    return normalizeWatermark(JSON.parse(raw))
  } catch (err) {
    console.warn(`[watermark] setting is not JSON, using the default: ${(err as Error).message}`)
    return DEFAULT_WATERMARK
  }
}

export function setAppWatermark(settings: WatermarkSettings): WatermarkSettings {
  const clean = normalizeWatermark(settings)
  const problem = watermarkProblem(clean)
  if (problem) throw new Error(problem)
  appSettingsRepo.setSetting(appSettingsRepo.WATERMARK_SETTING_KEY, JSON.stringify(clean))
  return clean
}

/** Figtree Bold, static instance of the UI's own variable font (OFL, resources/fonts/OFL.txt). */
function watermarkFontPath(): string {
  const root = app.isPackaged ? path.join(process.resourcesPath, 'fonts') : path.join(__dirname, '..', 'resources', 'fonts')
  return path.join(root, 'Figtree-Bold.ttf')
}

export interface TextSpan {
  text: string
  color: string
}

/**
 * Coloured text as one RGBA PNG (the watermark's and the shorts captions' one rasterizer): `spans` are drawn at
 * Figtree Bold `fontPx` with Pango, padded by `pad`. Under them goes a dark halo made from the text's own shape:
 * shifted `drop` px down-right, blurred by `blur`, alpha multiplied by `alpha`. alpha < 1 is a soft shadow; alpha
 * far above 1 saturates the blurred edge into a solid outline, which Pango/sharp cannot stroke any other way.
 */
export async function renderTextPng(
  spans: readonly TextSpan[],
  o: { fontPx: number; pad: number; drop: number; blur: number; alpha: number },
): Promise<Buffer> {
  // `drop` shifts the shadow down-right inside the same canvas size, so the two layers stack at (0,0).
  const draw = (color: (s: TextSpan) => string, drop: number) =>
    sharp({
      text: {
        text: spans.map((s) => `<span foreground="${color(s)}">${escapeMarkup(s.text)}</span>`).join(''),
        fontfile: watermarkFontPath(),
        font: `Figtree Bold ${o.fontPx}`,
        rgba: true,
        dpi: 72,
      },
    })
      .extend({ top: o.pad + drop, bottom: o.pad - drop, left: o.pad + drop, right: o.pad - drop, background: '#0000' })
      .png()
      .toBuffer()
  const [fill, shadow] = await Promise.all([draw((s) => s.color, 0), draw(() => '#000000', o.drop)])
  const soft = await sharp(shadow).blur(o.blur).linear([1, 1, 1, o.alpha], [0, 0, 0, 0]).png().toBuffer()
  return sharp(soft)
    .composite([{ input: fill, left: 0, top: 0 }])
    .png()
    .toBuffer()
}

// A soft dark shadow under the chosen colour: readable over the blurred gutter and over white art alike.
const textMark = (s: WatermarkSettings) =>
  renderTextPng([{ text: s.text, color: s.textColor }], {
    fontPx: TEXT_RENDER_PX,
    pad: TEXT_PAD,
    drop: 4,
    blur: TEXT_SHADOW_BLUR,
    alpha: 0.7,
  })

/**
 * The mark as a PNG in tmp, and where it goes in the frame. Null = no watermark. Throws when one is on but can't
 * be drawn: a silently unwatermarked video is the worse failure, and this runs before the first clip.
 */
export async function prepareWatermark(
  s: WatermarkSettings = appWatermark(),
  frame: VideoFrame = LANDSCAPE,
): Promise<{ path: string; x: number; y: number } | null> {
  if (!s.enabled) return null
  const problem = watermarkProblem(s)
  if (problem) throw new Error(`Watermark: ${problem} (Settings → Watermark)`)

  let source: Buffer
  if (s.kind === 'image') {
    const file = resolvePath(s.imageAssetId!)
    if (!file) throw new Error('Watermark: the image file is gone. Pick it again in Settings → Watermark, or turn the watermark off.')
    source = await sharp(file).rotate().ensureAlpha().png().toBuffer()
  } else {
    source = await textMark(s)
  }

  const meta = await sharp(source).metadata()
  const box = markBox(s, meta.width ?? 1, meta.height ?? 1, frame)
  const out = tmpFile('.png')
  await sharp(source).resize(box.w, box.h, { fit: 'fill' }).ensureAlpha().linear([1, 1, 1, s.opacity], [0, 0, 0, 0]).png().toFile(out)
  return { path: out, x: box.x, y: box.y }
}
