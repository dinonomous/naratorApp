import sharp from 'sharp'
import { packCHW, rawInput, type RawImage } from '../shared/media/rawImage'

/**
 * CLIP's own preprocessing, from resources/models/preprocessor_config.json — one function for the
 * piscina worker AND tools/evals/facebubble-eval.ts, so the eval embeds what the app embeds.
 * NOT the YOLO letterbox used elsewhere in this app: CLIP trained on shortest-edge resize + centre
 * crop, and grey bars it never saw are noise in the embedding.
 */
export const CLIP_SIZE = 224
const MEAN = [0.48145466, 0.4578275, 0.40821073]
const STD = [0.26862954, 0.26130258, 0.27577711]

/** A face to encode: decoded pixels, or the bytes/path of a stored reference image. */
export type EmbedSource = RawImage | Buffer | string

export async function clipTensor(src: EmbedSource): Promise<Float32Array> {
  // fit:'cover' + centre == "resize shortest edge to 224, then centre-crop 224".
  const input = typeof src === 'string' || Buffer.isBuffer(src) ? sharp(src) : sharp(src.data, rawInput(src))
  const { data, info } = await input
    .resize(CLIP_SIZE, CLIP_SIZE, { fit: 'cover', position: 'centre', kernel: 'cubic' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return packCHW({ data, width: info.width, height: info.height, channels: info.channels }, MEAN, STD)
}
