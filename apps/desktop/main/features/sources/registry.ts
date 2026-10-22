import { scrapeEpisode } from './puppeteer/genericScraper'
import type { ChapterImageProvider, MangaSource } from './types'
import { createChapterImageProvider } from './factory'
import { webtoonsSource } from './webtoons/source'
import { mangadexSource } from './mangadex/source'
import { asuraSource } from './asura/source'

export const sources: MangaSource[] = [webtoonsSource, mangadexSource, asuraSource]

export function getSource(id: string): MangaSource {
  const source = sources.find((s) => s.id === id)
  if (!source) throw new Error(`Unknown scraper source: ${id}`)
  return source
}

/**
 * The only source-selection point for chapter imports. A linked series wins
 * (MangaDex chapter ids are UUIDs, not URLs); unlinked URLs use their host or
 * the generic browser reader.
 */
export function getChapterImageProvider(sourceId: string | null | undefined, viewerUrl: string): ChapterImageProvider {
  return createChapterImageProvider(sourceId, viewerUrl, getSource, async (url) => (await scrapeEpisode(url)).urls)
}
