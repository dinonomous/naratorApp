import fs from 'fs/promises'
import path from 'path'
import { randomUUID } from 'crypto'
import log from '~/core/logger'
import { importFile, tmpFile } from '~/shared/storage'
import { storageDirs } from '~/shared/storage/paths'
import { replaceAsset } from '~/shared/storage/lifecycle'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as jobsRepo from '~/shared/db/repository/jobs'
import { scrapeEpisode } from './puppeteer/genericScraper'
import { downloadPanels } from './shared/download'
import { stitchPanels } from './shared/stitch'
import { getWebtoonsChapterImageUrls } from './webtoons/api'
import { getMangaDexChapterImageUrls } from './mangadex/api'
import { getAsuraChapterImageUrls } from './asura/api'

/**
 * Scrapes one webtoon episode URL, stitches it into a single tall image, and
 * registers/updates the chapter row.
 * Re-scraping an existing chapter number replaces its raw image via
 * `replaceAsset()` rather than orphaning the old one.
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
  let urls: string[]
  let title: string

  // Detect MangaDex UUID pattern (before attempting URL parsing)
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (uuidPattern.test(url)) {
    log.info('[scrape] Using MangaDex-specific scraper')
    urls = await getMangaDexChapterImageUrls(url)
    title = ''
  } else {
    const urlObj = new URL(url)
    if (urlObj.hostname.includes('webtoons.com')) {
      log.info('[scrape] Using webtoons-specific scraper')
      urls = await getWebtoonsChapterImageUrls(url)
      title = ''
    } else if (/asurascans\.com|asuracomic\.net/.test(urlObj.hostname)) {
      log.info('[scrape] Using Asura Scans-specific scraper')
      urls = await getAsuraChapterImageUrls(url)
      title = ''
    } else {
      const episodeData = await scrapeEpisode(url)
      urls = episodeData.urls
      title = episodeData.title
    }
  }

  const panelsDir = path.join(storageDirs().tmp, `scrape-${randomUUID()}`)
  try {
    const localPaths = await downloadPanels(urls, panelsDir)
    const stitchedPath = tmpFile('.png')
    await stitchPanels(localPaths, stitchedPath)

    const existing = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)
    let chapterId: number
    if (existing) {
      await replaceAsset(existing.rawImageAssetId, stitchedPath, (newAssetId) => {
        chaptersRepo.updateChapter(existing.id, { rawImageAssetId: newAssetId, sourceUrl: url })
      })
      chapterId = existing.id
    } else {
      const asset = await importFile(stitchedPath, 'generated')
      const chapter = chaptersRepo.insertChapter({
        seriesSlug,
        chapterNumber,
        rawImageAssetId: asset.id,
        sourceUrl: url,
      })
      chapterId = chapter.id
    }

    return { chapterId, title, panelCount: urls.length }
  } finally {
    await fs.rm(panelsDir, { recursive: true, force: true })
  }
}
