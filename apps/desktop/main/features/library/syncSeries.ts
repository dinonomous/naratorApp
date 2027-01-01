import { EventEmitter } from 'node:events'
import log from '~/core/logger'
import * as seriesRepo from '~/shared/db/repository/series'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as syncsRepo from '~/shared/db/repository/seriesSyncs'
import { getSource } from '~/features/sources/registry'
import { newSourceChapters } from './syncDiff'

/**
 * The one path that asks a source for its chapter list and registers any
 * chapter not in the library yet (as a stub — pulling images stays manual).
 * The Chapters page's Sync button, the background poller and the MCP tool all
 * call this, so a double click or a poller tick can never insert twice.
 */

export interface SyncResult {
  registered: number[]
  alreadyPresent: number
}

export interface SeriesSyncEvent {
  slug: string
  registered: number[]
}

const bus = new EventEmitter()
const inFlight = new Map<string, Promise<SyncResult>>()

export function onSeriesSyncChange(listener: (event: SeriesSyncEvent) => void): () => void {
  bus.on('sync', listener)
  return () => bus.off('sync', listener)
}

export function syncSeriesChapters(slug: string): Promise<SyncResult> {
  const running = inFlight.get(slug)
  if (running) return running
  const run = runSync(slug).finally(() => inFlight.delete(slug))
  inFlight.set(slug, run)
  return run
}

async function runSync(slug: string): Promise<SyncResult> {
  const series = seriesRepo.getSeries(slug)
  if (!series) throw new Error(`No such series: ${slug}`)
  if (!series.sourceId || !series.sourceExternalId) throw new Error('This series has no linked source to sync from.')

  const sourceId = series.sourceId
  const externalId = series.sourceExternalId
  try {
    const sourceChapters = await getSource(sourceId).getChapters(externalId)
    const existingNumbers = chaptersRepo.listChaptersBySeries(slug).map((c) => c.chapterNumber)
    const fresh = newSourceChapters(sourceChapters, existingNumbers)
    for (const ch of fresh) {
      chaptersRepo.insertChapter({ seriesSlug: slug, chapterNumber: ch.number, sourceUrl: ch.viewerUrl, title: ch.title || null })
    }
    const registered = fresh.map((c) => c.number).sort((a, b) => a - b)
    const lastSeenChapter = sourceChapters.length ? Math.max(...sourceChapters.map((c) => c.number)) : null
    syncsRepo.recordSyncSuccess(slug, { atMs: Date.now(), lastSeenChapter })
    if (registered.length) {
      log.info(`[sync] ${slug}: ${registered.length} new chapter(s) — ${registered.join(', ')}`)
      bus.emit('sync', { slug, registered })
    }
    return { registered, alreadyPresent: sourceChapters.length - registered.length }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    syncsRepo.recordSyncFailure(slug, { atMs: Date.now(), error: message })
    throw err
  }
}
