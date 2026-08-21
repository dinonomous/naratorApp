import sharp from 'sharp'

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
 */
export async function encodePanelImage(imagePath: string, maxPx = 512): Promise<EncodedImage | null> {
  try {
    const { data, info } = await sharp(imagePath)
      .resize(maxPx, maxPx, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer({ resolveWithObject: true })
    return {
      dataUrl: `data:image/jpeg;base64,${data.toString('base64')}`,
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
