import fsp from 'fs/promises'
import path from 'path'
import { randomUUID } from 'crypto'
import sharp from 'sharp'
import { CHAPTER_STRIP_HEIGHT, type ImageStrip } from './chapterImage'

export interface PreparedChapterImage {
  width: number
  height: number
  revision: string
  strips: Array<ImageStrip & { stripIndex: number }>
  cleanup(): Promise<void>
}

function aborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('Chapter image preparation cancelled')
}

export async function prepareChapterStrips(
  files: readonly string[],
  scratchDir: string,
  signal?: AbortSignal,
): Promise<PreparedChapterImage> {
  aborted(signal)
  if (!files.length) throw new Error('No chapter images to prepare')
  const metadata = []
  for (const file of files) {
    aborted(signal)
    const meta = await sharp(file, { limitInputPixels: false }).metadata()
    if (!meta.width || !meta.height || (meta.pages ?? 1) !== 1) throw new Error(`Invalid chapter image: ${file}`)
    metadata.push(meta)
  }
  const width = Math.min(
    800,
    metadata.reduce((maximum, meta) => Math.max(maximum, meta.width!), 0),
  )
  await fsp.mkdir(scratchDir, { recursive: true })
  const dir = await fsp.mkdtemp(path.join(scratchDir, 'chapter-strips-'))
  const cleanup = () => fsp.rm(dir, { recursive: true, force: true })
  const strips: PreparedChapterImage['strips'] = []
  let height = 0
  try {
    for (const file of files) {
      aborted(signal)
      // One disk normalization per source fixes the interpolation mapping across every storage seam.
      const normalized = path.join(dir, 'normalized.png')
      await sharp(file, { sequentialRead: true, limitInputPixels: false })
        .resize({ width })
        .flatten({ background: '#ffffff' })
        .toColourspace('srgb')
        .removeAlpha()
        .png()
        .toFile(normalized)
      const actual = await sharp(normalized, { limitInputPixels: false }).metadata()
      if (actual.width !== width || !actual.height) throw new Error('Invalid normalized chapter image dimensions')
      for (let top = 0; top < actual.height; top += CHAPTER_STRIP_HEIGHT) {
        aborted(signal)
        const stripPath = path.join(dir, `${strips.length}.png`)
        const info = await sharp(normalized, { sequentialRead: true, limitInputPixels: false })
          .extract({ left: 0, top, width, height: Math.min(CHAPTER_STRIP_HEIGHT, actual.height - top) })
          .png()
          .toFile(stripPath)
        if (info.width !== width || info.height <= 0 || info.height > CHAPTER_STRIP_HEIGHT)
          throw new Error('Invalid chapter strip dimensions')
        strips.push({ path: stripPath, stripIndex: strips.length, width: info.width, height: info.height, offsetY: height })
        height += info.height
        if (!Number.isSafeInteger(height)) throw new Error('Chapter image height exceeds safe coordinates')
      }
      await fsp.rm(normalized)
    }
    aborted(signal)
    return { width, height, revision: randomUUID(), strips, cleanup }
  } catch (error) {
    await cleanup()
    throw error
  }
}
