import { scrapeEpisode } from './puppeteer/genericScraper'
import type { ChapterImageProvider, ChapterSource, MangaSource } from './types'
import { createChapterImageProvider } from './factory'
import { webtoonsSource } from './webtoons/source'
import { mangadexSource } from './mangadex/source'
import { asuraSource } from './asura/source'
import { comizySource } from './comizy/source'

export const sources: MangaSource[] = [webtoonsSource, mangadexSource, asuraSource]

// Import-only adapters stay out of the catalog UI until they support browsing.
const chapterSources: ChapterSource[] = [...sources, comizySource]

function getChapterSource(id: string): ChapterSource {
  const source = chapterSources.find((s) => s.id === id)
  if (!source) throw new Error(`Unknown chapter source: ${id}`)
  return source
}

export function getSource(id: string): MangaSource {
  const source = sources.find((s) => s.id === id)
  if (!source) throw new Error(`Unknown scraper source: ${id}`)
  return source
}

/**
 * The only source-selection point for chapter imports. URLs use their host or
 * the generic browser reader; opaque identifiers may use the linked series
 * (MangaDex chapter ids are UUIDs, not URLs).
 */
export function getChapterImageProvider(sourceId: string | null | undefined, viewerUrl: string): ChapterImageProvider {
  return createChapterImageProvider(sourceId, viewerUrl, getChapterSource, async (url) => (await scrapeEpisode(url)).urls)
}
