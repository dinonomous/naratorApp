import fsp from 'fs/promises'
import path from 'path'
import { randomUUID } from 'crypto'
import sharp from 'sharp'
import { CHAPTER_STRIP_HEIGHT, type ImageStrip } from './chapterImage'
import { frameDelayMs, representativeFrame } from './panelAnimation'

export interface PreparedChapterImage {
  width: number
  height: number
  revision: string
  strips: Array<ImageStrip & { stripIndex: number }>
  /** Multi-frame sources (GIF, animated WebP). The strips hold frame one; these rows say where it sits. */
  animatedSources: Array<{ file: string; top: number; height: number; frameCount: number; durationMs: number; stillFrame: number }>
  cleanup(): Promise<void>
}

function loopDurationMs(delays: number[] | undefined, frames: number): number {
  let total = 0
  for (let i = 0; i < frames; i++) total += frameDelayMs(delays?.[i])
  return total
}

/**
 * The frame the still shows: the one most unlike frame 0 (a GIF often opens empty, its story in the middle frames).
 * One decode of every page, each squeezed to 32x32 grey (sharp resizes a multi-page image page by page).
 */
async function stillFrameOf(file: string, pages: number): Promise<number> {
  const S = 32
  const thumbs = await sharp(file, { pages: -1, limitInputPixels: false })
    .flatten({ background: '#ffffff' })
    .greyscale()
    .resize(S, S, { fit: 'fill' }) // per page: sharp sizes each page of a multi-page image
    .raw()
    .toBuffer()
  const distance = (a: number, b: number) => {
    let sum = 0
    for (let i = 0; i < S * S; i++) sum += Math.abs(thumbs[a * S * S + i] - thumbs[b * S * S + i])
    return sum
  }
  return representativeFrame(pages, distance)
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
    // A multi-frame image is fine: sharp decodes frame one for the strips (its `pages` default is 1).
    const frameHeight = meta.pageHeight ?? meta.height
    if (!meta.width || !frameHeight) throw new Error(`Invalid chapter image: ${file}`)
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
  const animatedSources: PreparedChapterImage['animatedSources'] = []
  let height = 0
  try {
    for (const [fileIndex, file] of files.entries()) {
      aborted(signal)
      const top = height
      const pages = metadata[fileIndex].pages ?? 1
      const stillFrame = pages > 1 ? await stillFrameOf(file, pages) : 0
      // One disk normalization per source fixes the interpolation mapping across every storage seam.
      const normalized = path.join(dir, 'normalized.png')
      await sharp(file, { sequentialRead: true, limitInputPixels: false, page: stillFrame })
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
      if (pages > 1)
        animatedSources.push({
          file,
          top,
          height: height - top,
          frameCount: pages,
          durationMs: loopDurationMs(metadata[fileIndex].delay, pages),
          stillFrame,
        })
    }
    aborted(signal)
    return { width, height, revision: randomUUID(), strips, animatedSources, cleanup }
  } catch (error) {
    await cleanup()
    throw error
  }
}
