import sharp from 'sharp'
import { buildFaceTagSvg, type FaceTag } from '../media/panelAnnotate'

export interface EncodedImage {
  dataUrl: string
  sentWidth: number
  sentHeight: number
}

/** A panel may be this many times taller than it is wide before height caps it too. */
const MAX_ASPECT = 8

/**
 * Downscales an image for the vision API and returns it as a base64 JPEG data
 * URL.
 *
 * `maxPx` caps the WIDTH, not a square box. Webtoon panels are tall strips, so
 * fitting them inside a square destroys the dimension that carries the text:
 * measured on one chapter, a 791x3692 panel went out at 110x512 and the mean
 * panel reached the model 285px wide from a ~780px source. At that width a
 * speech-bubble tail — the only thing that says WHO is speaking — is gone, and
 * vision was mis-attributing dialogue as a result.
 *
 * The height bound is a backstop for absurdly long strips, so one panel cannot
 * expand into an enormous number of image tiles. `withoutEnlargement` keeps a
 * small panel at its own size rather than upscaling detail that isn't there.
 *
 * `faceTags` draws identified characters onto the image (box + name) for the
 * model to read. Two things about it that matter:
 *
 * - **They are drawn after the downscale, never before.** A label sized for a
 *   1000px panel lands around 6px once the panel is resized to 512 — unreadable,
 *   and a tag the model can't read is worse than no tag, since it still occludes
 *   art. That is why the overlay takes normalized coordinates and is composited
 *   here, at the size actually sent, rather than by the caller.
 * - **This copy is ephemeral.** It exists only inside the request; the panel
 *   images that reach the final video come from `panelCropFile` and never pass
 *   through here. Callers that must see unmodified art (cast enrolment picking a
 *   face) simply omit the argument.
 */
export async function encodePanelImage(
  imagePath: string,
  maxPx = 768,
  faceTags: FaceTag[] = [],
): Promise<EncodedImage | null> {
  try {
    const resized = sharp(imagePath).resize({
      width: maxPx,
      height: maxPx * MAX_ASPECT,
      fit: 'inside',
      withoutEnlargement: true,
    })
    const { data, info } = await resized.jpeg({ quality: 85 }).toBuffer({ resolveWithObject: true })

    const svg = buildFaceTagSvg(info.width, info.height, faceTags)
    if (!svg) {
      return {
        dataUrl: `data:image/jpeg;base64,${data.toString('base64')}`,
        sentWidth: info.width,
        sentHeight: info.height,
      }
    }

    const tagged = await sharp(data)
      .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
      .jpeg({ quality: 85 })
      .toBuffer()
    return {
      dataUrl: `data:image/jpeg;base64,${tagged.toString('base64')}`,
      sentWidth: info.width,
      sentHeight: info.height,
    }
  } catch (err) {
    console.warn(`[llm] Failed to encode panel image ${imagePath}:`, err)
    return null
  }
}

/** Character reference image -> data URL, re-encoded at JPEG 85 on each call. */
export async function encodeCharacterFaceAsset(assetPath: string): Promise<string | null> {
  try {
    const buf = await sharp(assetPath).jpeg({ quality: 85 }).toBuffer()
    return `data:image/jpeg;base64,${buf.toString('base64')}`
  } catch (err) {
    console.warn(`[llm] Failed to encode character face ${assetPath}:`, err)
    return null
  }
}
