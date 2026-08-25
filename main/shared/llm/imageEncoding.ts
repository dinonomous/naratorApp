import sharp from 'sharp'
import { buildFaceTagSvg, type FaceTag } from '~/shared/media/panelAnnotate'

export interface EncodedImage {
  dataUrl: string
  sentWidth: number
  sentHeight: number
}

/**
 * Downscales an image for the vision API and returns it as a base64 JPEG data
 * URL — ported from `llm.py::encode_panel_image`. `fit: 'inside'` +
 * `withoutEnlargement: true` matches PIL's `img.thumbnail((limit, limit))`
 * exactly: scale down to fit within the box, preserving aspect ratio, never
 * upscale a smaller image.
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
  maxPx = 512,
  faceTags: FaceTag[] = [],
): Promise<EncodedImage | null> {
  try {
    const resized = sharp(imagePath).resize(maxPx, maxPx, { fit: 'inside', withoutEnlargement: true })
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

/**
 * Character reference image -> data URL for the vision prompt — ported from
 * `llm.py::encode_character_face`. Python decodes a stored base64 JPEG and
 * re-encodes it; here the reference lives as an `assets` row instead, so this
 * reads the file from disk — but the re-encode itself (JPEG quality 85, at
 * call time) is the same live behavior, not just a storage relocation. Called
 * inline for every vision batch, mirroring Python exactly.
 */
export async function encodeCharacterFaceAsset(assetPath: string): Promise<string | null> {
  try {
    const buf = await sharp(assetPath).jpeg({ quality: 85 }).toBuffer()
    return `data:image/jpeg;base64,${buf.toString('base64')}`
  } catch (err) {
    console.warn(`[llm] Failed to encode character face ${assetPath}:`, err)
    return null
  }
}
