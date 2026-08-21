import { MangaSource } from './types'
import { webtoonsSource } from './webtoons/source'
import { mangadexSource } from './mangadex/source'

export const sources: MangaSource[] = [webtoonsSource, mangadexSource]

export function getSource(id: string): MangaSource {
  const source = sources.find((s) => s.id === id)
  if (!source) throw new Error(`Unknown scraper source: ${id}`)
  return source
}
