import fs from 'fs/promises'
import path from 'path'
import { randomUUID } from 'crypto'
import log from '~/core/logger'
import { storageDirs } from '~/shared/storage/paths'
import { importChapterImages } from '~/shared/media/chapterImageImport'
import * as seriesRepo from '~/shared/db/repository/series'
import * as jobsRepo from '~/shared/db/repository/jobs'
import { downloadPanels } from './shared/download'
import { getChapterImageProvider } from './registry'

/**
 * Scrapes one episode and atomically publishes normalized image strips.
 */
export async function scrapeChapter(
  seriesSlug: string,
  chapterNumber: number,
  url: string,
): Promise<{ chapterId: number; title: string; panelCount: number }> {
  // Logged as a job for the same reason every stage is: the pull is minutes of
  // Puppeteer work, and without a row the Activity page can't show it ran or
  // failed. Keyed to the series — the chapter row may not exist yet.
  const job = jobsRepo.createJob({ type: 'scrape', entityType: 'series', entityId: seriesSlug })
  jobsRepo.markRunning(job.id)
  try {
    const result = await scrapeChapterInner(seriesSlug, chapterNumber, url)
    jobsRepo.markDone(job.id)
    return result
  } catch (err) {
    jobsRepo.markFailed(job.id, err instanceof Error ? err.message : String(err))
    throw err
  }
}

async function scrapeChapterInner(
  seriesSlug: string,
  chapterNumber: number,
  url: string,
): Promise<{ chapterId: number; title: string; panelCount: number }> {
  const sourceId = seriesRepo.getSeries(seriesSlug)?.sourceId
  const provider = getChapterImageProvider(sourceId, url)
  log.info(`[scrape] Reading chapter images via ${provider.sourceId ?? 'generic browser'} source`)
  const urls = await provider.getImageUrls()

  const panelsDir = path.join(storageDirs().tmp, `scrape-${randomUUID()}`)
  try {
    const localPaths = await downloadPanels(urls, panelsDir)
    const chapter = await importChapterImages({ seriesSlug, chapterNumber, sourceUrl: url }, localPaths)
    return { chapterId: chapter.id, title: '', panelCount: urls.length }
  } finally {
    await fs.rm(panelsDir, { recursive: true, force: true })
  }
}
