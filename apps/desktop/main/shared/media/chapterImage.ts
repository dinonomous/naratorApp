import fsp from 'fs/promises'
import path from 'path'
import { createHash, randomUUID } from 'crypto'
import sharp from 'sharp'
import type { RawImage } from './rawImage'

export const CHAPTER_STRIP_HEIGHT = 8000
export const CHAPTER_IMAGE_BYTES = 64 * 1024 * 1024

export interface PixelRect {
  left: number
  top: number
  width: number
  height: number
}

export interface ChapterImageSource {
  width: number
  height: number
  revision: string
  readRegion(rect: PixelRect, signal?: AbortSignal): Promise<RawImage | null>
  close(): void
}

export interface ImageStrip {
  path: string
  width: number
  height: number
  offsetY: number
}

export interface StripSource {
  width: number
  height: number
  revision: string
  strips: readonly ImageStrip[]
}

const cache = new Map<string, RawImage>()
const pending = new Map<string, Promise<RawImage>>()
let cachedBytes = 0
let assemblies = 0
let peakAssemblies = 0
let decodes = 0
const waiters: Array<() => void> = []

export function chapterImageStats() {
  return { cachedBytes, cachedStrips: cache.size, pendingDecodes: pending.size, assemblies, peakAssemblies, decodes }
}

function aborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('Chapter image read cancelled')
}

async function slot(signal?: AbortSignal): Promise<() => void> {
  aborted(signal)
  if (assemblies >= 2) {
    await new Promise<void>((resolve, reject) => {
      const ready = () => {
        signal?.removeEventListener('abort', cancel)
        resolve()
      }
      const cancel = () => {
        const index = waiters.indexOf(ready)
        if (index !== -1) waiters.splice(index, 1)
        reject(new Error('Chapter image read cancelled'))
      }
      waiters.push(ready)
      signal?.addEventListener('abort', cancel, { once: true })
    })
  } else {
    assemblies++
    peakAssemblies = Math.max(peakAssemblies, assemblies)
  }
  return () => {
    const next = waiters.shift()
    if (next) next()
    else assemblies--
  }
}

function dimensions(width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    !Number.isSafeInteger(width * height * 3)
  ) {
    throw new Error('Invalid chapter image dimensions')
  }
}

export function clampChapterRegion(rect: PixelRect, width: number, height: number): PixelRect | null {
  if (!Object.values(rect).every(Number.isFinite)) throw new Error('Invalid chapter image rectangle')
  if (rect.width <= 0 || rect.height <= 0) return null
  const left = Math.min(width, Math.max(0, Math.round(rect.left)))
  const top = Math.min(height, Math.max(0, Math.round(rect.top)))
  const right = Math.min(width, Math.max(0, Math.round(rect.left + rect.width)))
  const bottom = Math.min(height, Math.max(0, Math.round(rect.top + rect.height)))
  return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null
}

async function decoded(key: string, strip: ImageStrip): Promise<RawImage> {
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  const existing = pending.get(key)
  if (existing) return existing
  const task = (async () => {
    const metadata = await sharp(strip.path, { limitInputPixels: false }).metadata()
    if (metadata.width !== strip.width || metadata.height !== strip.height || (metadata.pages ?? 1) !== 1) {
      throw new Error(`Chapter strip dimensions do not match metadata: ${strip.path}`)
    }
    if (strip.width * strip.height * 3 > CHAPTER_IMAGE_BYTES) throw new Error('Decoded chapter strip exceeds the 64 MiB budget')
    const { data, info } = await sharp(strip.path, { sequentialRead: true, limitInputPixels: false })
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    if (info.channels !== 3 || data.length !== strip.width * strip.height * 3) throw new Error('Invalid RGB chapter strip')
    decodes++
    const raw = { data, width: info.width, height: info.height, channels: 3 }
    while (cachedBytes + data.length > CHAPTER_IMAGE_BYTES && cache.size) {
      const oldest = cache.keys().next().value!
      cachedBytes -= cache.get(oldest)!.data.length
      cache.delete(oldest)
    }
    cache.set(key, raw)
    cachedBytes += data.length
    return raw
  })()
  pending.set(key, task)
  try {
    return await task
  } finally {
    pending.delete(key)
  }
}

function reader(source: StripSource, load: (strip: ImageStrip) => Promise<RawImage>): ChapterImageSource {
  dimensions(source.width, source.height)
  if (!source.revision) throw new Error('Missing chapter image revision')
  let offset = 0
  for (const strip of source.strips) {
    dimensions(strip.width, strip.height)
    if (strip.width !== source.width || strip.offsetY !== offset || strip.height > CHAPTER_STRIP_HEIGHT) {
      throw new Error('Chapter image strips must have equal width and contiguous offsets')
    }
    offset += strip.height
  }
  if (offset !== source.height) throw new Error('Chapter image strips do not cover the chapter height')
  let closed = false
  return {
    width: source.width,
    height: source.height,
    revision: source.revision,
    async readRegion(rect, signal) {
      if (closed) throw new Error('Chapter image source is closed')
      aborted(signal)
      const box = clampChapterRegion(rect, source.width, source.height)
      if (!box) return null
      const bytes = box.width * box.height * 3
      if (bytes > CHAPTER_IMAGE_BYTES) throw new Error('Chapter image region exceeds 64 MiB; request a smaller region')
      const release = await slot(signal)
      try {
        aborted(signal)
        if (closed) throw new Error('Chapter image source is closed')
        const data = Buffer.allocUnsafe(bytes)
        for (const strip of source.strips) {
          const top = Math.max(box.top, strip.offsetY)
          const bottom = Math.min(box.top + box.height, strip.offsetY + strip.height)
          if (top >= bottom) continue
          const image = await load(strip)
          aborted(signal)
          for (let y = top; y < bottom; y++) {
            const start = ((y - strip.offsetY) * image.width + box.left) * 3
            image.data.copy(data, (y - box.top) * box.width * 3, start, start + box.width * 3)
          }
        }
        return { data, width: box.width, height: box.height, channels: 3 }
      } finally {
        release()
      }
    },
    close() {
      closed = true
    },
  }
}

export function openStripSource(source: StripSource): ChapterImageSource {
  return reader(source, (strip) => decoded(`${source.revision}:${strip.path}`, strip))
}

const pendingBands = new Map<string, Promise<void>>()

export async function openLegacySource(file: string, revision: string, cacheDir: string): Promise<ChapterImageSource> {
  const meta = await sharp(file, { limitInputPixels: false }).metadata()
  if ((meta.pages ?? 1) !== 1) throw new Error('Multi-page chapter images are not supported')
  const width = meta.width ?? 0
  const height = meta.height ?? 0
  dimensions(width, height)
  const bandHeight = Math.min(CHAPTER_STRIP_HEIGHT, Math.floor(CHAPTER_IMAGE_BYTES / (width * 3)))
  if (bandHeight < 1) throw new Error('Chapter image width exceeds the 64 MiB region budget')
  const identity = createHash('sha256').update(`${revision}:${file}`).digest('hex')
  const strips: ImageStrip[] = []
  for (let top = 0; top < height; top += bandHeight) {
    strips.push({ path: path.join(cacheDir, identity, `${top}.png`), width, height: Math.min(bandHeight, height - top), offsetY: top })
  }
  return reader({ width, height, revision, strips }, async (strip) => {
    let band = pendingBands.get(strip.path)
    if (!band) {
      band = (async () => {
        try {
          await fsp.access(strip.path)
          return
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
        await fsp.mkdir(path.dirname(strip.path), { recursive: true })
        const partial = `${strip.path}.${randomUUID()}.part`
        try {
          await sharp(file, { sequentialRead: true, limitInputPixels: false })
            .extract({ left: 0, top: strip.offsetY, width, height: strip.height })
            .toColourspace('srgb')
            .removeAlpha()
            .png()
            .toFile(partial)
          await fsp.rename(partial, strip.path)
        } finally {
          await fsp.rm(partial, { force: true })
        }
      })()
      pendingBands.set(strip.path, band)
      void band.then(
        () => pendingBands.delete(strip.path),
        () => pendingBands.delete(strip.path),
      )
    }
    await band
    return decoded(`${revision}:${strip.path}`, strip)
  })
}
