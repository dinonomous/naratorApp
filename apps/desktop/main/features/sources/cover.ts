import path from 'path'
import fs from 'fs/promises'
import log from '~/core/logger'
import * as seriesRepo from '~/shared/db/repository/series'
import { tmpFile } from '~/shared/storage'
import { replaceAsset } from '~/shared/storage/lifecycle'
import { getSource } from './registry'
import { downloadOne } from './shared/download'

const inflight = new Map<string, Promise<void>>()

/**
 * Downloads the series' source cover into asset storage, once. A series with no
 * linked source, or one that already has a cover, is left alone; a failed
 * download is logged and retried the next time something asks.
 * Concurrent callers (create + the library backfill) share one download.
 */
export async function ensureSeriesCover(slug: string) {
  const series = seriesRepo.getSeries(slug)
  if (!series || series.coverAssetId || !series.sourceId || !series.sourceExternalId) return series
  const { sourceId, sourceExternalId } = series
  let run = inflight.get(slug)
  if (!run) {
    run = (async () => {
      let tmp: string | null = null
      try {
        const { coverUrl } = await getSource(sourceId).getSeries(sourceExternalId)
        if (!coverUrl) return
        const ext = path.extname(new URL(coverUrl).pathname).toLowerCase() || '.jpg'
        tmp = await downloadOne(coverUrl, tmpFile(ext))
        await replaceAsset(null, tmp, (id) => seriesRepo.updateSeries(slug, { coverAssetId: id }))
      } catch (err) {
        log.warn(`[cover] ${slug}: could not download the source cover`, err)
      } finally {
        if (tmp) await fs.rm(tmp, { force: true })
      }
    })().finally(() => inflight.delete(slug))
    inflight.set(slug, run)
  }
  await run
  return seriesRepo.getSeries(slug)
}
