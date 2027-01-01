import http from 'http'
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { createHash, randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import log from 'electron-log/main'
import sharp from 'sharp'
import { getAsset } from './index'
import { absFromRel, storageDirs } from './paths'
import { parseRange } from './httpRange'
import { noteCacheFile } from './cache'
import * as panelsRepo from '../db/repository/panels'
import * as panelRotationsRepo from '../db/repository/panelRotations'
import { chapterPreviewBandFile, chapterRegionBuffer, panelAnimationCachedFile, panelCropCachedFile } from '../media/panelImage'
import { chapterImageCacheIdentity } from '../media/chapterImageSource'
import type { PixelRect } from '../media/chapterImage'
import type { Panel } from '../db/schema'

/**
 * Serves stored files to the renderer over `http://127.0.0.1:<port>`.
 *
 * Why a localhost server instead of a custom `media://` protocol: a custom
 * scheme is rejected (`ERR_UNKNOWN_URL_SCHEME`) when loaded cross-origin from
 * the Next.js dev server's http origin. `127.0.0.1` is treated as trustworthy
 * by Chromium, so it loads from both the dev http origin and the packaged
 * `app://` origin without mixed-content issues — and http gives us range
 * requests (video/audio seeking) for free.
 *
 * A random per-launch token gates access so other local processes can't read
 * arbitrary files by guessing URLs.
 */
let base = ''
const token = randomBytes(24).toString('hex')

/**
 * Resolves a panel's narration wav, synthesizing it when missing. Passed in at
 * startup rather than imported: `shared/` must not reach into `features/`, and
 * this is the only route that needs a feature's logic.
 */
export type PanelAudioResolver = (panelId: number) => Promise<string | null>
let resolvePanelAudio: PanelAudioResolver = async () => null

/** The text-removed panel JPEG (features/cleaning), or null to serve the plain crop. Injected, same reason as audio. */
export type PanelCleanResolver = (panel: Panel, opts: { framed: boolean }) => Promise<string | null>
let resolvePanelClean: PanelCleanResolver = async () => null

export function startMediaServer(opts: { panelAudio: PanelAudioResolver; panelClean: PanelCleanResolver }): Promise<void> {
  if (base) return Promise.resolve()
  resolvePanelAudio = opts.panelAudio
  resolvePanelClean = opts.panelClean
  const server = http.createServer((req, res) => {
    // One net for every route: an async throw here would otherwise surface as
    // an unhandled rejection (the crash dialog in a packaged build) and leave
    // the request hanging.
    handleRequest(req, res).catch((err) => {
      log.warn(`[media] ${req.url?.split('?')[0]} failed:`, err)
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      base = `http://127.0.0.1:${port}`
      resolve()
    })
  })
}

/** Full URL the renderer puts in <img>/<audio>/<video> src. */
export function mediaUrl(id: string): string {
  return `${base}/media/${encodeURIComponent(id)}?t=${token}`
}

/** Null-safe `mediaUrl` for the many optional asset-id columns (videoAssetId, thumbnailAssetId, ...). */
export function mediaUrlOrNull(id: string | null | undefined): string | null {
  return id ? mediaUrl(id) : null
}

/**
 * Panel pictures are cut from the chapter's raw image per request — there is
 * no stored file behind this URL. The bbox rides along as a cache key so the
 * response can be cached hard yet a bbox edit still shows up immediately.
 */
export function panelUrl(panel: Panel, opts: { framed?: boolean; clean?: string; rotation?: number } = {}): string {
  const box = `${panel.bboxX1}-${panel.bboxY1}-${panel.bboxX2}-${panel.bboxY2}`
  // The effective framing rect (hand trim, else auto frame — see panelImage.effectiveTrim) rides along too
  // so a changed one busts the cache — same reason the bbox itself is in the URL rather than just the id.
  const framed = opts.framed ? `&f=1&r=${encodeURIComponent(panel.trimBbox ?? panel.autoTrimBbox ?? '')}` : ''
  const turns = opts.framed ? (opts.rotation ?? panelRotationsRepo.getForPanel(panel.id)) : 0
  const rotation = turns ? `&q=${turns}` : ''
  // The text-removal key (features/cleaning cleanKey), when the monitor shows the cleaned panel.
  const clean = opts.clean ? `&c=${encodeURIComponent(opts.clean)}` : ''
  const revision = chapterImageCacheIdentity(panel.chapterId) ?? ''
  return `${base}/panel/${panel.id}?t=${token}&v=${revision}&b=${box}${framed}${rotation}${clean}`
}

/** An animated panel's framed frames (plan 36). Same cache-busting query as `panelUrl`'s framed form. */
export function panelAnimationUrl(panel: Panel, rotation?: number): string {
  const box = `${panel.bboxX1}-${panel.bboxY1}-${panel.bboxX2}-${panel.bboxY2}`
  const revision = chapterImageCacheIdentity(panel.chapterId) ?? ''
  const turns = rotation ?? panelRotationsRepo.getForPanel(panel.id)
  const rotated = turns ? `&q=${turns}` : ''
  return `${base}/panel-anim/${panel.id}?t=${token}&v=${revision}&b=${box}&r=${encodeURIComponent(panel.trimBbox ?? panel.autoTrimBbox ?? '')}${rotated}`
}

/** A bounded preview band, keyed by the immutable chapter source revision. */
export function chapterPreviewUrl(chapterId: number, revision: string, top: number): string {
  return `${base}/preview/${chapterId}?t=${token}&v=${revision}&y=${top}`
}

export function chapterRegionUrl(chapterId: number, revision: string, rect: PixelRect): string {
  return `${base}/region/${chapterId}?t=${token}&v=${revision}&x=${rect.left}&y=${rect.top}&w=${rect.width}&h=${rect.height}`
}

/** Panel narration audio, synthesized on demand. `version` busts the cache after a re-synth. */
export function panelAudioUrl(panelId: number, version: number): string {
  return `${base}/audio/${panelId}?t=${token}&v=${version}`
}

/** Scratch preview audio (the voice editor's ▶): a file in storage/tmp named `tts-preview-*.wav`, nothing else. */
export function tmpAudioUrl(name: string): string {
  return `${base}/tmpaudio/${encodeURIComponent(name)}?t=${token}`
}

/**
 * A small square preview of an image asset.
 *
 * The asset manager lists a whole library at once, and the originals here are
 * full-resolution webtoon strips — one is 91 MB. Pointing a 48px `<img>` at
 * that is what made the list crawl: the browser downloads and decodes the whole
 * thing to draw a thumbnail. This serves a cached downscale instead.
 */
export function assetThumbUrl(id: string): string {
  return `${base}/thumb/${encodeURIComponent(id)}?t=${token}`
}

/**
 * A disk-cached copy of a remote image, served from the local media server.
 * YouTube's image CDN (yt3.ggpht.com) rate-limits bursts with 429, so the first
 * request fetches once with retries and every later one is served from cache.
 */
export function remoteImageUrl(remoteUrl: string): string {
  return `${base}/img?t=${token}&u=${encodeURIComponent(remoteUrl)}`
}

const notFound = (res: http.ServerResponse): void => void res.writeHead(404).end('not found')

/** A response whose URL carries its own cache key (bbox, revision, asset id), so it never goes stale. */
function sendImmutable(res: http.ServerResponse, body: Buffer, contentType: string): void {
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'Cache-Control': 'public, max-age=31536000, immutable',
  })
  res.end(body)
}

/** Remote image hosts we cache (YouTube thumbnails/avatars). Never a generic proxy. */
function isAllowedImageHost(url: URL): boolean {
  if (url.protocol !== 'https:') return false
  const host = url.hostname.toLowerCase()
  return host.endsWith('.ggpht.com') || host.endsWith('.ytimg.com') || host.endsWith('.googleusercontent.com')
}

const IMAGE_RETRY_DELAYS_MS = [0, 1000, 3000]

/**
 * Serve a remote image through a content-addressed disk cache under
 * storage/cache/remote-images/. Fetches once (with short retries on 429/5xx),
 * then never hits the remote host for that URL again while the file exists.
 */
async function serveRemoteImage(res: http.ServerResponse, rawUrl: string | null): Promise<void> {
  if (!rawUrl) return void res.writeHead(400).end('missing url')
  let target: URL
  try {
    target = new URL(rawUrl)
  } catch {
    return void res.writeHead(400).end('invalid url')
  }
  if (!isAllowedImageHost(target)) return void res.writeHead(400).end('host not allowed')

  const hash = createHash('sha256').update(target.toString()).digest('hex')
  const dir = path.join(storageDirs().cache, 'remote-images')
  const file = path.join(dir, hash)
  const typeFile = `${file}.type`

  try {
    const body = await fsp.readFile(file)
    const contentType = await fsp.readFile(typeFile, 'utf8').catch(() => 'image/jpeg')
    res.writeHead(200, {
      'Content-Type': contentType.trim() || 'image/jpeg',
      'Content-Length': body.length,
      'Cache-Control': 'public, max-age=86400',
    })
    res.end(body)
    return
  } catch {
    // not cached yet
  }

  let lastStatus = 502
  for (const delay of IMAGE_RETRY_DELAYS_MS) {
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
    try {
      const upstream = await fetch(target, {
        redirect: 'error', // never follow a redirect from an allowed host to an arbitrary one
        signal: AbortSignal.timeout(15_000),
        headers: { Accept: 'image/*' },
      })
      if (!upstream.ok) {
        lastStatus = upstream.status === 429 ? 429 : 502
        continue
      }
      const contentType = upstream.headers.get('content-type') ?? 'image/jpeg'
      if (!contentType.startsWith('image/')) {
        lastStatus = 502
        break
      }
      const body = Buffer.from(await upstream.arrayBuffer())
      if (body.length === 0 || body.length > 10 * 1024 * 1024) {
        lastStatus = 502
        break
      }
      await fsp.mkdir(dir, { recursive: true })
      const nonce = randomBytes(6).toString('hex')
      const tmpFile = `${file}.${nonce}.part`
      const tmpType = `${typeFile}.${nonce}.part`
      await fsp.writeFile(tmpFile, body)
      await fsp.writeFile(tmpType, contentType)
      await fsp.rename(tmpFile, file)
      await fsp.rename(tmpType, typeFile)
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': body.length,
        'Cache-Control': 'public, max-age=86400',
      })
      res.end(body)
      return
    } catch (err) {
      lastStatus = 502
      log.warn(`[media] image fetch failed for ${target.hostname}: ${(err as Error).message}`)
    }
  }
  res.writeHead(lastStatus, { 'Cache-Control': 'no-store' }).end()
}

/** Aborts when the client goes away before the response ends, so abandoned renders stop. */
function abortOnClose(res: http.ServerResponse): AbortSignal {
  const stop = new AbortController()
  res.once('close', () => {
    if (!res.writableEnded) stop.abort()
  })
  return stop.signal
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*') // allow fetch() from the renderer

  const url = new URL(req.url ?? '/', base)
  if (url.searchParams.get('t') !== token) {
    res.writeHead(403).end('forbidden')
    return
  }

  if (url.pathname === '/img') return serveRemoteImage(res, url.searchParams.get('u'))

  const [, route, key] = /^\/(media|panel|panel-anim|audio|thumb|preview|region|tmpaudio)\/([^/]+)$/.exec(url.pathname) ?? []
  if (route === 'panel-anim') return servePanelAnimation(res, Number(key), url.searchParams.get('v'))
  if (route === 'panel')
    return servePanelCrop(res, Number(key), url.searchParams.get('f') === '1', url.searchParams.get('v'), url.searchParams.has('c'))
  if (route === 'preview') return serveChapterPreview(res, Number(key), url.searchParams)
  if (route === 'region') return serveChapterRegion(res, Number(key), url.searchParams)
  if (route === 'audio') return servePanelAudio(req, res, Number(key))
  if (route === 'thumb') return serveAssetThumb(res, decodeURIComponent(key))
  if (route === 'tmpaudio') {
    // A fixed name shape, so this can never reach another tmp file (or out of tmp).
    const name = decodeURIComponent(key)
    if (!/^tts-preview-[0-9a-f-]+\.wav$/.test(name)) return notFound(res)
    return streamFile(req, res, path.join(storageDirs().tmp, name), 'audio/wav')
  }

  const asset = route === 'media' ? getAsset(decodeURIComponent(key)) : undefined
  if (!asset) {
    return notFound(res)
  }
  return streamFile(req, res, absFromRel(asset.relPath), asset.mime)
}

/**
 * The gallery's panel picture, from the on-disk crop cache.
 *
 * It used to be cut live per request; that re-decoded the whole chapter strip
 * every time, which is what made a panel take seconds to appear while TTS had
 * the CPU. `panelCropCachedFile` does it once per bbox.
 */
async function servePanelCrop(
  res: http.ServerResponse,
  panelId: number,
  framed: boolean,
  revision: string | null,
  clean: boolean,
): Promise<void> {
  const panel = Number.isFinite(panelId) ? panelsRepo.getPanel(panelId) : undefined
  if (!panel || !revision || chapterImageCacheIdentity(panel.chapterId) !== revision) {
    return notFound(res)
  }
  // Cleaned only when the URL asks for it (`panelUrl`'s `clean`, the editor's monitor). Every other picture is the
  // original crop: castId's cards need the lettering, and this used to blank it everywhere.
  const cropPath = await (async () =>
    (clean && (await resolvePanelClean(panel, { framed }))) || (await panelCropCachedFile(panel, { framed })))().catch((err) => {
    log.warn(`[media] panel ${panelId} crop failed: ${(err as Error).message}`)
    return null
  })
  if (!cropPath || chapterImageCacheIdentity(panel.chapterId) !== revision) {
    return notFound(res)
  }
  const buf = await fsp.readFile(cropPath)
  if (chapterImageCacheIdentity(panel.chapterId) !== revision) {
    return notFound(res)
  }
  // Safe to cache forever: `panelUrl` puts the bbox in the query string, so a
  // different crop is a different URL.
  sendImmutable(res, buf, 'image/jpeg')
}

/** An animated panel's framed frames as one looping WebP (`panelAnimationUrl`); 404 for a still panel. */
async function servePanelAnimation(res: http.ServerResponse, panelId: number, revision: string | null): Promise<void> {
  const panel = Number.isFinite(panelId) ? panelsRepo.getPanel(panelId) : undefined
  if (!panel || !revision || chapterImageCacheIdentity(panel.chapterId) !== revision) return notFound(res)
  const file = await panelAnimationCachedFile(panel).catch((err) => {
    log.warn(`[media] panel ${panelId} animation failed: ${(err as Error).message}`)
    return null
  })
  if (!file) return notFound(res)
  sendImmutable(res, await fsp.readFile(file), 'image/webp')
}

/** Bounded chapter preview; failures remain visible and retryable in the canvas. */
async function serveChapterPreview(res: http.ServerResponse, chapterId: number, params: URLSearchParams): Promise<void> {
  const revision = params.get('v')
  const top = params.has('y') ? Number(params.get('y')) : NaN
  if (
    !Number.isSafeInteger(chapterId) ||
    !Number.isSafeInteger(top) ||
    top < 0 ||
    !revision ||
    chapterImageCacheIdentity(chapterId) !== revision
  ) {
    return notFound(res)
  }
  const signal = abortOnClose(res)
  const previewPath = await chapterPreviewBandFile(chapterId, top, revision, signal).catch((err) => {
    log.warn(`[preview] chapter ${chapterId} failed:`, err)
    return null
  })
  if (!previewPath || chapterImageCacheIdentity(chapterId) !== revision) {
    return notFound(res)
  }
  const buffer = await fsp.readFile(previewPath)
  if (chapterImageCacheIdentity(chapterId) !== revision) return notFound(res)
  sendImmutable(res, buffer, 'image/jpeg')
}

async function serveChapterRegion(res: http.ServerResponse, chapterId: number, params: URLSearchParams): Promise<void> {
  const revision = params.get('v')
  const rect = {
    left: Number(params.get('x')),
    top: Number(params.get('y')),
    width: Number(params.get('w')),
    height: Number(params.get('h')),
  }
  if (
    !Number.isSafeInteger(chapterId) ||
    !['x', 'y', 'w', 'h'].every((name) => params.has(name)) ||
    !Object.values(rect).every(Number.isFinite) ||
    rect.width <= 0 ||
    rect.height <= 0
  ) {
    res.writeHead(400).end('invalid region')
    return
  }
  if (!revision || chapterImageCacheIdentity(chapterId) !== revision) return notFound(res)
  const signal = abortOnClose(res)
  let buffer: Buffer | null
  try {
    // The source clamps to the chapter bounds before enforcing its allocation
    // limit, so a mostly off-image rectangle is allowed when its actual crop is small.
    buffer = await chapterRegionBuffer(chapterId, rect, revision, signal)
  } catch (error) {
    if (error instanceof Error && error.message.includes('region exceeds 64 MiB')) {
      res.writeHead(413).end('Region exceeds the 64 MiB RGB limit; request a smaller region')
      return
    }
    throw error
  }
  if (!buffer || chapterImageCacheIdentity(chapterId) !== revision) return notFound(res)
  sendImmutable(res, buffer, 'image/png')
}

const THUMB_PX = 96

/**
 * Cached square thumbnail for an image asset, generated on first request.
 *
 * Cached under `storage/cache/` — derived, regenerable, and safe to lose — and
 * keyed by asset id, which is enough: an asset's bytes never change (a
 * replacement is a new id, see `replaceAsset`).
 */
async function serveAssetThumb(res: http.ServerResponse, assetId: string): Promise<void> {
  const asset = getAsset(assetId)
  if (!asset || asset.kind !== 'image') {
    return notFound(res)
  }

  const cachePath = path.join(storageDirs().cache, 'thumbs', `${assetId}.jpg`)
  try {
    if (!fs.existsSync(cachePath)) {
      await fsp.mkdir(path.dirname(cachePath), { recursive: true })
      const tmpPath = `${cachePath}.part`
      await sharp(absFromRel(asset.relPath), { limitInputPixels: false })
        .resize(THUMB_PX, THUMB_PX, { fit: 'cover', position: 'top' })
        .jpeg({ quality: 72 })
        .toFile(tmpPath)
      await fsp.rename(tmpPath, cachePath)
    }
    void noteCacheFile(cachePath, 'thumbnail')
  } catch {
    return notFound(res)
  }

  const buf = await fsp.readFile(cachePath)
  sendImmutable(res, buf, 'image/jpeg')
}

async function servePanelAudio(req: http.IncomingMessage, res: http.ServerResponse, panelId: number): Promise<void> {
  const wavPath = Number.isFinite(panelId)
    ? await resolvePanelAudio(panelId).catch((err) => {
        log.warn(`[media] panel ${panelId} audio failed: ${(err as Error).message}`)
        return null
      })
    : null
  if (!wavPath) {
    return notFound(res)
  }
  return streamFile(req, res, wavPath, 'audio/wav')
}

async function streamFile(req: http.IncomingMessage, res: http.ServerResponse, abs: string, mime: string): Promise<void> {
  let size: number
  try {
    size = (await fsp.stat(abs)).size
  } catch {
    return notFound(res)
  }

  res.setHeader('Content-Type', mime)
  res.setHeader('Accept-Ranges', 'bytes')

  const range = req.headers.range ? parseRange(req.headers.range, size) : undefined
  if (range === null) {
    res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end()
    return
  }
  if (range) {
    res.writeHead(206, {
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      'Content-Length': range.end - range.start + 1,
    })
  } else {
    res.writeHead(200, { 'Content-Length': size })
  }
  // pipe() does not forward errors, and an unlistened stream 'error' is an
  // uncaught exception. A file deleted mid-stream (a re-synth replacing a wav,
  // the orphan sweep) must end this response, not the main process.
  fs.createReadStream(abs, range)
    .on('error', (err) => {
      log.warn(`[media] stream of ${abs} failed:`, err)
      res.destroy()
    })
    .pipe(res)
}
