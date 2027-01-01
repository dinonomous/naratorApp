import { EventEmitter } from 'node:events'
import log from '~/core/logger'
import * as seriesRepo from '~/shared/db/repository/series'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as syncsRepo from '~/shared/db/repository/seriesSyncs'
import { getSource } from '~/features/sources/registry'
import { createSingleFlight, syncNow, type SyncResult } from './syncRunner'

/**
 * The one path that asks a source for its chapter list and registers any
 * chapter not in the library yet (as a stub — pulling images stays manual).
 * The Chapters page's Sync button, the background poller and the MCP tool all
 * call this, so a double click or a poller tick can never insert twice.
 */

export type { SyncResult }

export interface SeriesSyncEvent {
  slug: string
  registered: number[]
}

const bus = new EventEmitter()
const singleFlight = createSingleFlight()

export function onSeriesSyncChange(listener: (event: SeriesSyncEvent) => void): () => void {
  bus.on('sync', listener)
  return () => bus.off('sync', listener)
}

export function syncSeriesChapters(slug: string): Promise<SyncResult> {
  return singleFlight(slug, () => runSync(slug))
}

async function runSync(slug: string): Promise<SyncResult> {
  const series = seriesRepo.getSeries(slug)
  if (!series) throw new Error(`No such series: ${slug}`)
  if (!series.sourceId || !series.sourceExternalId) throw new Error('This series has no linked source to sync from.')

  const sourceId = series.sourceId
  const externalId = series.sourceExternalId
  try {
    const result = await syncNow({
      fetchChapters: () => getSource(sourceId).getChapters(externalId),
      existingNumbers: () => chaptersRepo.listChaptersBySeries(slug).map((c) => c.chapterNumber),
      insertChapter: (ch) =>
        chaptersRepo.insertChapter({ seriesSlug: slug, chapterNumber: ch.number, sourceUrl: ch.viewerUrl, title: ch.title || null }),
      recordSuccess: (atMs) => syncsRepo.recordSyncSuccess(slug, { atMs }),
      recordFailure: (atMs, error) => syncsRepo.recordSyncFailure(slug, { atMs, error }),
    })
    if (result.registered.length) {
      log.info(`[sync] ${slug}: ${result.registered.length} new chapter(s) — ${result.registered.join(', ')}`)
    }
    bus.emit('sync', { slug, registered: result.registered })
    return result
  } catch (err) {
    // Also let an open Chapters page refresh its "last check failed" note.
    bus.emit('sync', { slug, registered: [] })
    throw err
  }
}
