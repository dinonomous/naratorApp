import sharp from 'sharp'
import { rawInput, type RawImage } from '../../shared/media/rawImage'

const FACE_REFERENCE_SIZE = 512

export function encodeFaceReference(image: RawImage): Promise<Buffer> {
  return sharp(image.data, rawInput(image)).resize(FACE_REFERENCE_SIZE, FACE_REFERENCE_SIZE, { fit: 'cover' }).jpeg().toBuffer()
}
