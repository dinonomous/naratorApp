import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline as streamPipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { app } from 'electron'
import { API_URL, MODELS_REMOTE, WEB_URL } from '~/core/config'
import log from '~/core/logger'
import { modelAad } from '~/ml/modelFormat'
import { modelPath } from '~/ml/onnx'
import { MODEL_FILES, type ModelName, type ModelSource } from '~/ml/workerPool'
import { apiFetch } from '../account/api'
import { onAccountChange } from '../account/session'
import { track } from '../account/telemetry'
import { compareVersions, foldersToPrune, modelDir, modelFilePath, type VersionDir } from './layout'

/**
 * Electron side of the model download: fetches `/v1/models`, downloads what's
 * missing (smallest first), and is the injected resolver `ml/workerPool.ts`
 * calls to find a model's bytes. Keys never leave `keys` below — the renderer
 * status type (`ModelStatusEntry`) has no field for one, so a key can't reach
 * the renderer by accident.
 */

export type ModelsState = 'idle' | 'checking' | 'downloading' | 'ready' | 'update_required' | 'error' | 'signed_out'
type EntryStatus = 'pending' | 'downloading' | 'verifying' | 'ready' | 'error'

interface ManifestModel {
  name: string
  version: string
  file: string
  url: string
  sha256: string
  size: number
  encrypted: boolean
  key?: string
}

interface ModelEntry {
  name: string
  version: string
  file: string
  url: string
  sha256: string
  size: number
  encrypted: boolean
  received: number
  status: EntryStatus
  error?: string
}

/** What the renderer sees — deliberately no key field, ever. */
export interface ModelStatusEntry {
  name: string
  version: string
  size: number
  received: number
  status: EntryStatus
  error: string | null
}

export interface ModelsStatus {
  state: ModelsState
  models: ModelStatusEntry[]
  error: string | null
  webUrl: string
  minAppVersion?: string
}

const bus = new EventEmitter()
const entries = new Map<string, ModelEntry>()
// The ONLY place a key is held. Never logged, never copied onto a ModelEntry
// or anywhere else that flows toward getModelsStatus()/the renderer.
const keys = new Map<string, Buffer>()

let overallState: ModelsState = 'idle'
let overallError: string | null = null
let minAppVersion: string | undefined
let prunedThisProcess = false
let manifestLoaded = false
// Re-verifying files already on disk is 'checking', not 'downloading' — otherwise the dialog pops on every launch.
let fetchingBytes = false
let syncing: Promise<void> | null = null
let initialized = false

function modelsRoot(): string {
  return join(app.getPath('userData'), 'models')
}

function emitChange(): void {
  bus.emit('change', getModelsStatus())
}

function setTopState(state: ModelsState, error: string | null = null): void {
  overallState = state
  overallError = error
  emitChange()
}

/** Re-derives the overall state from per-model status once entries mutate (download progress, verify, etc). */
function recomputeDownloadState(): void {
  const all = [...entries.values()]
  if (all.length === 0) return
  if (all.some((e) => e.status === 'error')) {
    overallState = 'error'
    overallError = 'Some models failed to download — retry from the download panel.'
  } else if (all.every((e) => e.status === 'ready')) {
    overallState = 'ready'
    overallError = null
  } else {
    overallState = fetchingBytes ? 'downloading' : 'checking'
    overallError = null
  }
  emitChange()
}

function updateEntry(name: string, patch: Partial<ModelEntry>): void {
  const current = entries.get(name)
  if (!current) return
  entries.set(name, { ...current, ...patch })
  recomputeDownloadState()
}

export function getModelsStatus(): ModelsStatus {
  return {
    state: overallState,
    models: [...entries.values()].map((e) => ({
      name: e.name,
      version: e.version,
      size: e.size,
      received: e.received,
      status: e.status,
      error: e.error ?? null,
    })),
    error: overallError,
    webUrl: WEB_URL,
    minAppVersion,
  }
}

export function onModelsChange(listener: (status: ModelsStatus) => void): () => void {
  bus.on('change', listener)
  return () => bus.off('change', listener)
}

/**
 * Merges a fresh `/v1/models` response into `entries`. A version bump for a
 * name resets it to `pending` — the deliberate "not ready until re-downloaded"
 * rule (the plan's stage-2 deviation: the server only ever hands back a key
 * for the newest version, so an old file becomes undecryptable the moment a
 * new one is published).
 */
function mergeManifest(models: ManifestModel[]): void {
  const seen = new Set<string>()
  for (const m of models) {
    seen.add(m.name)
    if (m.encrypted && m.key) keys.set(m.name, Buffer.from(m.key, 'base64'))

    const current = entries.get(m.name)
    if (current && compareVersions(current.version, m.version) === 0) {
      entries.set(m.name, { ...current, url: m.url, sha256: m.sha256, size: m.size, encrypted: m.encrypted })
      continue
    }
    // A manifest is never expected to go backwards (the server always answers
    // with the newest eligible row) — but a ready file is worth more than a
    // theoretical downgrade, so a lower version never displaces one already verified.
    if (current?.status === 'ready' && compareVersions(m.version, current.version) < 0) continue
    entries.set(m.name, {
      name: m.name,
      version: m.version,
      file: m.file,
      url: m.url,
      sha256: m.sha256,
      size: m.size,
      encrypted: m.encrypted,
      received: 0,
      status: 'pending',
    })
  }
  // A name the manifest no longer serves at all (e.g. `--deactivate` with
  // nothing to replace it) drops out, so it stops rendering as a phantom row.
  for (const name of [...entries.keys()]) if (!seen.has(name)) entries.delete(name)
}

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

async function listVersionDirs(root: string): Promise<VersionDir[]> {
  const out: VersionDir[] = []
  let names: string[]
  try {
    names = await readdir(root)
  } catch {
    return out
  }
  for (const name of names) {
    let versions: string[]
    try {
      versions = await readdir(join(root, name))
    } catch {
      continue
    }
    for (const version of versions) out.push({ name, version })
  }
  return out
}

/** Prunes version folders the manifest no longer names. Only ever called once per process — see doSync(). */
async function pruneStaleVersions(manifest: ManifestModel[]): Promise<void> {
  const root = modelsRoot()
  const existing = await listVersionDirs(root)
  const stale = foldersToPrune(
    existing,
    manifest.map((m) => ({ name: m.name, version: m.version })),
  )
  for (const d of stale) {
    await rm(modelDir(root, d.name, d.version), { recursive: true, force: true }).catch((err) =>
      log.warn(`[models] could not prune ${d.name}@${d.version}: ${err instanceof Error ? err.message : String(err)}`),
    )
  }
}

async function downloadOne(name: string): Promise<void> {
  const entry = entries.get(name)
  if (!entry) return
  updateEntry(name, { status: 'verifying', error: undefined })

  const root = modelsRoot()
  const target = modelFilePath(root, entry.name, entry.version, entry.file, entry.encrypted)
  const partPath = `${target}.part`

  try {
    await mkdir(modelDir(root, entry.name, entry.version), { recursive: true })

    // Re-verify a completed file once per process before trusting it — cheap
    // next to the download itself, and catches disk corruption / tampering.
    if (await fileMatches(target, entry.size, entry.sha256)) {
      updateEntry(name, { status: 'ready', received: entry.size })
      return
    }
    await rm(target, { force: true })
    fetchingBytes = true
    updateEntry(name, { status: 'downloading' })

    const partStat = await statSafe(partPath)
    // A .part at or past the full size can't be resumed (the server answers 416 forever) — start over.
    if (partStat && partStat.size >= entry.size) await rm(partPath, { force: true })
    const resumeFrom = partStat && partStat.size < entry.size ? partStat.size : 0
    const startedAt = Date.now()

    const isOurs = entry.url.startsWith(API_URL)
    const init: RequestInit = resumeFrom > 0 ? { headers: { Range: `bytes=${resumeFrom}-` } } : {}
    const res = isOurs ? await apiFetch(entry.url.slice(API_URL.length), init) : await fetch(entry.url, init)
    if (res.status === 416) await rm(partPath, { force: true }) // stale .part; the retry starts clean
    if (!res.ok && res.status !== 206) throw new Error(`download failed: ${res.status}`)
    if (!res.body) throw new Error('empty response body')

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
        updateEntry(name, { received })
      }
    })
    await streamPipeline(nodeStream, out)
    updateEntry(name, { received, status: 'verifying' })

    if (!(await sha256File(partPath).then((h) => h === entry.sha256))) {
      await rm(partPath, { force: true })
      throw new Error('downloaded file failed verification (checksum mismatch)')
    }
    await rename(partPath, target)
    updateEntry(name, { status: 'ready', received: entry.size })
    track('model_download_completed', {
      name: entry.name,
      version: entry.version,
      bytes: entry.size,
      seconds: (Date.now() - startedAt) / 1000,
      resumed,
    })
  } catch (err) {
    updateEntry(name, { status: 'error', error: err instanceof Error ? err.message : String(err) })
    throw err
  }
}

async function downloadPending(): Promise<void> {
  const pending = [...entries.values()].filter((e) => e.status === 'pending').sort((a, b) => a.size - b.size)
  for (const entry of pending) {
    if (entries.get(entry.name)?.status !== 'pending') continue // moved on already (a race with retryModels/a new manifest)
    try {
      await downloadOne(entry.name)
    } catch (err) {
      log.warn(`[models] ${entry.name} download failed: ${err instanceof Error ? err.message : String(err)}`)
      // status is already 'error' (set inside downloadOne) — keep going with the rest.
    }
  }
}

async function doSync(): Promise<void> {
  setTopState('checking')
  let res: Response
  try {
    res = await apiFetch('/v1/models', { headers: { 'x-app-version': app.getVersion() } })
  } catch (err) {
    setTopState('error', err instanceof Error ? err.message : String(err))
    return
  }
  if (!res.ok) {
    setTopState('error', `Could not check for model updates (${res.status})`)
    return
  }

  const body = (await res.json()) as { minAppVersion: string; updateRequired?: boolean; models?: ManifestModel[] }
  minAppVersion = body.minAppVersion
  if (body.updateRequired) {
    setTopState('update_required')
    return
  }

  mergeManifest(body.models ?? [])
  manifestLoaded = true
  if (!prunedThisProcess) {
    // Only the FIRST successful manifest of this process prunes — before any
    // pool could have opened a version folder. A later manifest (a background
    // re-check) never prunes again, so an in-flight download is never yanked
    // out from under an open session.
    prunedThisProcess = true
    await pruneStaleVersions(body.models ?? [])
  }
  recomputeDownloadState()
  await downloadPending()
}

function syncManifest(): Promise<void> {
  if (!syncing) syncing = doSync().finally(() => (syncing = null))
  return syncing
}

/** Wire-up, called once from background.ts. No-op entirely when !MODELS_REMOTE. */
export function initModelStore(): void {
  if (initialized || !MODELS_REMOTE) return
  initialized = true
  onAccountChange((status) => {
    if (status.state === 'signed_in') void syncManifest()
    else if (status.state === 'signed_out') {
      keys.clear()
      setTopState('signed_out')
    }
  })
}

/** `models.retry` — re-fetches the manifest and resumes anything that errored. */
export async function retryModels(): Promise<void> {
  if (!MODELS_REMOTE) return
  for (const [name, e] of entries) if (e.status === 'error') entries.set(name, { ...e, status: 'pending', error: undefined })
  await syncManifest()
}

/** Start-of-run gate, next to `requireSignedIn()`. Per-model readiness is NOT
 * checked here — a specific unready model surfaces as that stage's own error
 * via `resolveModelSource`, so a chunk waiting on the panel detector doesn't
 * block narration/tts stages that need different, already-ready models. */
export function requireModelsReady(): void {
  if (!MODELS_REMOTE) return
  if (overallState === 'signed_out') throw new Error('Sign in to download models.')
  if (overallState === 'update_required') throw new Error(`This version of Narator is no longer supported — update at ${WEB_URL}.`)
}

/**
 * Injected into `ml/workerPool.ts` as `setModelSource`. Dev (`!MODELS_REMOTE`)
 * and "not in this manifest, still on a dev machine" both fall back to the
 * plain `resources/models/<file>` — everything else either returns a real
 * source or throws a message naming what's wrong.
 */
export function resolveModelSource(name: ModelName): ModelSource {
  if (!MODELS_REMOTE) return { path: modelPath(MODEL_FILES[name]) }
  if (overallState === 'update_required') throw new Error(`This version of Narator is no longer supported — update at ${WEB_URL}.`)
  if (overallState === 'signed_out') throw new Error('Sign in to download models.')

  const entry = entries.get(name)
  if (!entry) {
    if (!app.isPackaged) return { path: modelPath(MODEL_FILES[name]) }
    if (!manifestLoaded) throw new Error('The model list has not loaded yet — check your connection and retry from the download dialog.')
    throw new Error(`"${name}" is not available for this app version.`)
  }
  if (entry.status !== 'ready') {
    const pct = entry.size > 0 ? Math.floor((entry.received / entry.size) * 100) : 0
    throw new Error(`Models are still downloading (${name} ${pct}%)`)
  }

  // Without its key an encrypted file would reach ONNX as if it were plain and fail cryptically.
  const key = entry.encrypted ? keys.get(name) : undefined
  if (entry.encrypted && !key) throw new Error('Sign in to unlock models.')

  const root = modelsRoot()
  return {
    path: modelFilePath(root, entry.name, entry.version, entry.file, entry.encrypted),
    key,
    aad: entry.encrypted ? modelAad(entry.name, entry.version) : undefined,
    version: entry.version,
  }
}
