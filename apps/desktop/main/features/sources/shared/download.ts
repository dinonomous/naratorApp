import fs from 'fs/promises'
import path from 'path'
import axios from 'axios'
import { scraperConfig as cfg } from '~/core/config'
import log from '~/core/logger'

/**
 * MangaDex serves pages from volunteer MangaDex@Home nodes, which can 404 a
 * page they haven't cached yet. Retrying the same node seconds later fails
 * the same way, so a failed node URL is retried against MangaDex's origin,
 * which serves the same path (`/data/<hash>/<file>`) and the same bytes.
 */
function mangadexOrigin(url: string): string | null {
  const { hostname, pathname } = new URL(url)
  const data = pathname.indexOf('/data/')
  if (!hostname.endsWith('.mangadex.network') || data < 0) return null
  return `https://uploads.mangadex.org${pathname.slice(data)}`
}

async function downloadOne(url: string, destPath: string, attempt = 1): Promise<string> {
  try {
    const headers: Record<string, string> = { 'User-Agent': cfg.userAgent }
    if (url.includes('webtoon-phinf.pstatic.net')) {
      headers['Referer'] = 'https://www.webtoons.com/'
    }
    const response = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: cfg.downloadTimeout,
      headers,
    })
    await fs.writeFile(destPath, Buffer.from(response.data))
    return destPath
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (attempt < cfg.downloadRetries) {
      const wait = attempt * 1000
      log.warn(`[scrape] Retry ${attempt}/${cfg.downloadRetries} for ${path.basename(destPath)} (${message})`)
      await new Promise((r) => setTimeout(r, wait))
      return downloadOne(mangadexOrigin(url) ?? url, destPath, attempt + 1)
    }
    throw new Error(`Failed to download ${url} after ${cfg.downloadRetries} attempts: ${message}`)
  }
}

async function runConcurrent<T>(tasks: Array<() => Promise<T>>, concurrency: number): Promise<T[]> {
  const results = new Array<T>(tasks.length)
  let index = 0
  async function worker() {
    while (index < tasks.length) {
      const i = index++
      results[i] = await tasks[i]()
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  return results
}

async function downloadPanels(urls: string[], outputDir: string): Promise<string[]> {
  await fs.mkdir(outputDir, { recursive: true })
  log.info(`[scrape] Downloading ${urls.length} panel(s) with concurrency=${cfg.downloadConcurrency}...`)

  let completed = 0
  const tasks = urls.map((url, i) => {
    const ext = (url.split('?')[0].match(/\.(jpe?g|png|webp|gif)$/i) || ['', '.jpg'])[0]
    const filename = `panel_${String(i + 1).padStart(4, '0')}${ext}`
    const destPath = path.join(outputDir, filename)
    return async () => {
      const result = await downloadOne(url, destPath)
      completed++
      if (completed % 5 === 0 || completed === urls.length) {
        log.info(`[scrape] Downloaded ${completed}/${urls.length} panels...`)
      }
      return result
    }
  })

  const localPaths = await runConcurrent(tasks, cfg.downloadConcurrency)
  log.info(`[scrape] Downloaded ${localPaths.length} panel(s) -> ${outputDir}`)
  return localPaths
}

export { downloadOne, runConcurrent, downloadPanels }
