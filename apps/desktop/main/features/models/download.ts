import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { rename, rm, stat } from 'node:fs/promises'
import { pipeline as streamPipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'

/**
 * The byte-moving half of the model store: resume from a `.part`, verify the sha256, rename into place.
 * Electron-free (the caller supplies how to make the request), so tools/checks/modelDownload.check.ts
 * runs it against a local http server. A wrong rule here either ships a corrupt model that dies
 * at launch, or re-downloads hundreds of MB the user already has.
 */

async function statSafe(path: string) {
  try {
    return await stat(path)
  } catch {
    return null
  }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

async function fileMatches(path: string, size: number, sha256: string): Promise<boolean> {
  const st = await statSafe(path)
  if (!st || st.size !== size) return false
  return (await sha256File(path)) === sha256
}

export interface FetchModelHooks {
  /** About to move bytes (the file is absent or stale). `resumeFrom` is the `.part` size being continued, else 0. */
  onStart?: (resumeFrom: number) => void
  /** Bytes on disk so far, throttled to ~4/s. */
  onProgress?: (received: number) => void
  /** Whole file received; the checksum is being computed. */
  onVerifying?: (received: number) => void
}

export interface FetchModelResult {
  /** The file was already complete and matched its checksum: nothing was requested. */
  skipped: boolean
  /** The server honoured the Range request and the download continued a `.part`. */
  resumed: boolean
}

export async function fetchModelFile(
  spec: { target: string; size: number; sha256: string },
  /** Makes the request; `init` carries the `Range` header when resuming. */
  request: (init: RequestInit) => Promise<Response>,
  hooks: FetchModelHooks = {},
): Promise<FetchModelResult> {
  const { target, size, sha256 } = spec
  const partPath = `${target}.part`

  // Re-verify a completed file before trusting it — cheap next to the download itself,
  // and catches disk corruption / tampering.
  if (await fileMatches(target, size, sha256)) return { skipped: true, resumed: false }
  await rm(target, { force: true })

  const partStat = await statSafe(partPath)
  // A .part at or past the full size can't be resumed (the server answers 416 forever) — start over.
  if (partStat && partStat.size >= size) await rm(partPath, { force: true })
  let resumeFrom = partStat && partStat.size < size ? partStat.size : 0
  let retried = false
  let res: Response
  for (;;) {
    hooks.onStart?.(resumeFrom)
    res = await request(resumeFrom > 0 ? { headers: { Range: `bytes=${resumeFrom}-` } } : {})
    if (res.status !== 416) break
    await rm(partPath, { force: true })
    if (retried) throw new Error('download failed: 416')
    retried = true
    resumeFrom = 0
  }
  if (!res.ok && res.status !== 206) throw new Error(`download failed: ${res.status}`)
  if (!res.body) throw new Error('empty response body')

  // 200 to a Range request means the server ignored it and is sending the whole file: start the .part over.
  const resumed = res.status === 206
  const out = createWriteStream(partPath, { flags: resumed ? 'a' : 'w' })
  let received = resumed ? resumeFrom : 0
  let lastEmit = 0
  const nodeStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream)
  nodeStream.on('data', (chunk: Buffer) => {
    received += chunk.length
    const now = Date.now()
    if (now - lastEmit > 250) {
      lastEmit = now
      hooks.onProgress?.(received)
    }
  })
  await streamPipeline(nodeStream, out)
  hooks.onVerifying?.(received)

  if ((await sha256File(partPath)) !== sha256) {
    await rm(partPath, { force: true })
    throw new Error('downloaded file failed verification (checksum mismatch)')
  }
  await rename(partPath, target)
  return { skipped: false, resumed }
}
