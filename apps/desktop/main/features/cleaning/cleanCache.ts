import { decodeImage, type RawImage } from '../../shared/media/rawImage'

/** A damaged derived cache can be rebuilt from the chapter image. */
export async function readCleanCache(path: string): Promise<RawImage | null> {
  try {
    return await decodeImage(path)
  } catch {
    return null
  }
}
