import { newSourceChapters } from './syncDiff'

/**
 * The electron-free core of a chapter sync (wired to real repositories and
 * sources by syncSeries.ts): runs one sync against injected dependencies and
 * collapses concurrent calls per key into one promise. Import-free so
 * tools/checks/syncSeries.check.ts can test it against a stub source.
 */

export interface SyncChapterInput {
  number: number
  viewerUrl: string
  title: string
}

export interface SyncResult {
  registered: number[]
  alreadyPresent: number
}

export interface SyncDeps {
  fetchChapters: () => Promise<SyncChapterInput[]>
  existingNumbers: () => number[]
  insertChapter: (chapter: SyncChapterInput) => void
  recordSuccess: (atMs: number) => void
  recordFailure: (atMs: number, error: string) => void
  now?: () => number
}

export async function syncNow(deps: SyncDeps): Promise<SyncResult> {
  const now = deps.now ?? Date.now
  try {
    const sourceChapters = await deps.fetchChapters()
    const fresh = newSourceChapters(sourceChapters, deps.existingNumbers())
    for (const chapter of fresh) deps.insertChapter(chapter)
    const registered = fresh.map((c) => c.number).sort((a, b) => a - b)
    deps.recordSuccess(now())
    return { registered, alreadyPresent: sourceChapters.length - registered.length }
  } catch (err) {
    deps.recordFailure(now(), err instanceof Error ? err.message : String(err))
    throw err
  }
}

/** Single-flight guard: concurrent calls with the same key share the first promise. */
export function createSingleFlight() {
  const inFlight = new Map<string, Promise<unknown>>()
  return function runSingleFlight<T>(key: string, task: () => Promise<T>): Promise<T> {
    const running = inFlight.get(key) as Promise<T> | undefined
    if (running) return running
    const promise = task().finally(() => inFlight.delete(key))
    inFlight.set(key, promise)
    return promise
  }
}
