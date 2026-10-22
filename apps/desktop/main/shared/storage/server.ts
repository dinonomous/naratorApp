import http from 'http'
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import log from 'electron-log/main'
import sharp from 'sharp'
import { getAsset } from './index'
import { absFromRel, storageDirs } from './paths'
import { parseRange } from './httpRange'
import * as panelsRepo from '../db/repository/panels'
import { chapterPreviewFile, panelCropCachedFile } from '../media/panelImage'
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
export function panelUrl(panel: Panel, opts: { framed?: boolean } = {}): string {
  const box = `${panel.bboxX1}-${panel.bboxY1}-${panel.bboxX2}-${panel.bboxY2}`
  // The effective framing rect (hand trim, else auto frame — see panelImage.effectiveTrim) rides along too
  // so a changed one busts the cache — same reason the bbox itself is in the URL rather than just the id.
  const framed = opts.framed ? `&f=1&r=${encodeURIComponent(panel.trimBbox ?? panel.autoTrimBbox ?? '')}` : ''
  return `${base}/panel/${panel.id}?t=${token}&b=${box}${framed}`
}

/**
 * Downscaled whole-chapter strip for the bbox canvas. Keyed by the raw image's
 * asset id, which never changes for given bytes (a re-pull is a new asset).
 */
export function chapterPreviewUrl(chapterId: number, rawImageAssetId: string): string {
  return `${base}/preview/${chapterId}?t=${token}&a=${rawImageAssetId}`
}

/** Panel narration audio, synthesized on demand. `version` busts the cache after a re-synth. */
export function panelAudioUrl(panelId: number, version: number): string {
  return `${base}/audio/${panelId}?t=${token}&v=${version}`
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

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*') // allow fetch() from the renderer

  const url = new URL(req.url ?? '/', base)
  if (url.searchParams.get('t') !== token) {
    res.writeHead(403).end('forbidden')
    return
  }

  const [, route, key] = /^\/(media|panel|audio|thumb|preview)\/([^/]+)$/.exec(url.pathname) ?? []
  if (route === 'panel') return servePanelCrop(res, Number(key), url.searchParams.get('f') === '1')
  if (route === 'preview') return serveChapterPreview(req, res, Number(key))
  if (route === 'audio') return servePanelAudio(req, res, Number(key))
  if (route === 'thumb') return serveAssetThumb(res, decodeURIComponent(key))

  const asset = route === 'media' ? getAsset(decodeURIComponent(key)) : undefined
  if (!asset) {
    res.writeHead(404).end('not found')
    return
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
async function servePanelCrop(res: http.ServerResponse, panelId: number, framed: boolean): Promise<void> {
  const panel = Number.isFinite(panelId) ? panelsRepo.getPanel(panelId) : undefined
  const cropPath = panel
    ? await panelCropCachedFile(panel, { framed }).catch((err) => {
        log.warn(`[media] panel ${panelId} crop failed: ${(err as Error).message}`)
        return null
      })
    : null
  if (!cropPath) {
    res.writeHead(404).end('not found')
    return
  }
  const buf = await fsp.readFile(cropPath)
  // Safe to cache forever: `panelUrl` puts the bbox in the query string, so a
  // different crop is a different URL.
  res.writeHead(200, {
    'Content-Type': 'image/jpeg',
    'Content-Length': buf.length,
    'Cache-Control': 'public, max-age=31536000, immutable',
  })
  res.end(buf)
}

/** Downscaled chapter strip for the bbox canvas — see chapterPreviewFile. */
async function serveChapterPreview(req: http.IncomingMessage, res: http.ServerResponse, chapterId: number): Promise<void> {
  // Logged, not swallowed: a failing preview degrades to the raw PNG in the
  // canvas, which looks like a broken image rather than an error.
  const previewPath = Number.isFinite(chapterId)
    ? await chapterPreviewFile(chapterId).catch((err) => {
        log.warn(`[preview] chapter ${chapterId} failed:`, err)
        return null
      })
    : null
  if (!previewPath) {
    res.writeHead(404).end('not found')
    return
  }
  return streamFile(req, res, previewPath, 'image/jpeg')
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
    res.writeHead(404).end('not found')
    return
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
  } catch {
    res.writeHead(404).end('not found')
    return
  }

  const buf = await fsp.readFile(cachePath)
  res.writeHead(200, {
    'Content-Type': 'image/jpeg',
    'Content-Length': buf.length,
    'Cache-Control': 'public, max-age=31536000, immutable',
  })
  res.end(buf)
}

async function servePanelAudio(req: http.IncomingMessage, res: http.ServerResponse, panelId: number): Promise<void> {
  const wavPath = Number.isFinite(panelId)
    ? await resolvePanelAudio(panelId).catch((err) => {
        log.warn(`[media] panel ${panelId} audio failed: ${(err as Error).message}`)
        return null
      })
    : null
  if (!wavPath) {
    res.writeHead(404).end('not found')
    return
  }
  return streamFile(req, res, wavPath, 'audio/wav')
}

async function streamFile(req: http.IncomingMessage, res: http.ServerResponse, abs: string, mime: string): Promise<void> {
  let size: number
  try {
    size = (await fsp.stat(abs)).size
  } catch {
    res.writeHead(404).end('not found')
    return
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
