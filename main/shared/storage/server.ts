import http from 'http'
import fs from 'fs'
import fsp from 'fs/promises'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { getAsset } from './index'
import { absFromRel } from './paths'
import * as panelsRepo from '../db/repository/panels'
import { panelCropBuffer } from '../media/panelImage'
import { ensurePanelAudio } from '~/features/tts/ttsSynth'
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

export function startMediaServer(): Promise<void> {
  if (base) return Promise.resolve()
  const server = http.createServer(handleRequest)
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
export function panelUrl(panel: Panel): string {
  const box = `${panel.bboxX1}-${panel.bboxY1}-${panel.bboxX2}-${panel.bboxY2}`
  return `${base}/panel/${panel.id}?t=${token}&b=${box}`
}

/** Panel narration audio, synthesized on demand. `version` busts the cache after a re-synth. */
export function panelAudioUrl(panelId: number, version: number): string {
  return `${base}/audio/${panelId}?t=${token}&v=${version}`
}

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*') // allow fetch() from the renderer

  const url = new URL(req.url ?? '/', base)
  if (url.searchParams.get('t') !== token) {
    res.writeHead(403).end('forbidden')
    return
  }

  const [, route, key] = /^\/(media|panel|audio)\/([^/]+)$/.exec(url.pathname) ?? []
  if (route === 'panel') return servePanelCrop(res, Number(key))
  if (route === 'audio') return servePanelAudio(req, res, Number(key))

  const asset = route === 'media' ? getAsset(decodeURIComponent(key)) : undefined
  if (!asset) {
    res.writeHead(404).end('not found')
    return
  }
  return streamFile(req, res, absFromRel(asset.relPath), asset.mime)
}

/** Live crop, straight from the raw image — nothing is written to disk for this. */
async function servePanelCrop(res: http.ServerResponse, panelId: number): Promise<void> {
  const panel = Number.isFinite(panelId) ? panelsRepo.getPanel(panelId) : undefined
  const buf = panel ? await panelCropBuffer(panel).catch(() => null) : null
  if (!buf) {
    res.writeHead(404).end('not found')
    return
  }
  // Safe to cache forever: `panelUrl` puts the bbox in the query string, so a
  // different crop is a different URL.
  res.writeHead(200, {
    'Content-Type': 'image/png',
    'Content-Length': buf.length,
    'Cache-Control': 'public, max-age=31536000, immutable',
  })
  res.end(buf)
}

async function servePanelAudio(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  panelId: number,
): Promise<void> {
  const wavPath = Number.isFinite(panelId) ? await ensurePanelAudio(panelId).catch(() => null) : null
  if (!wavPath) {
    res.writeHead(404).end('not found')
    return
  }
  return streamFile(req, res, wavPath, 'audio/wav')
}

async function streamFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  abs: string,
  mime: string,
): Promise<void> {
  let size: number
  try {
    size = (await fsp.stat(abs)).size
  } catch {
    res.writeHead(404).end('not found')
    return
  }

  res.setHeader('Content-Type', mime)
  res.setHeader('Accept-Ranges', 'bytes')

  const range = req.headers.range
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range)
    let start = m?.[1] ? Number(m[1]) : 0
    let end = m?.[2] ? Number(m[2]) : size - 1
    if (!Number.isFinite(start)) start = 0
    if (!Number.isFinite(end) || end >= size) end = size - 1
    if (start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end()
      return
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': end - start + 1,
    })
    fs.createReadStream(abs, { start, end }).pipe(res)
  } else {
    res.writeHead(200, { 'Content-Length': size })
    fs.createReadStream(abs).pipe(res)
  }
}
