import { MangaSource, SourceSearchResult, SourceSeriesDetails, SourceChapter } from '../types'
import { searchMangaDex, getMangaDexRanking, getMangaDexSeries, getMangaDexChapters, getMangaDexChapterImageUrls } from './api'

export const mangadexSource: MangaSource = {
  id: 'mangadex',
  name: 'MangaDex',
  async search(query: string): Promise<SourceSearchResult[]> {
    const results = await searchMangaDex(query)
    return results.map((r) => ({
      externalId: r.id,
      title: r.title,
      coverUrl: r.coverUrl,
      publicUrl: r.publicUrl,
    }))
  },
  async browseDefault(): Promise<SourceSearchResult[]> {
    const results = await getMangaDexRanking()
    return results.map((r) => ({
      externalId: r.id,
      title: r.title,
      coverUrl: r.coverUrl,
      publicUrl: r.publicUrl,
    }))
  },
  async getSeries(externalId: string): Promise<SourceSeriesDetails> {
    const series = await getMangaDexSeries(externalId)
    return {
      externalId: series.id,
      title: series.title,
      coverUrl: series.coverUrl,
      publicUrl: series.publicUrl,
      author: series.author,
      description: series.description,
      genres: series.genres,
      state: series.state,
    }
  },
  async getChapters(externalId: string): Promise<SourceChapter[]> {
    const chapters = await getMangaDexChapters(externalId)
    return chapters.map((c) => ({
      externalId: c.id,
      number: c.number,
      title: c.title,
      viewerUrl: c.id, // UUID, not a real URL
      uploadDateMillis: c.publishAtMillis,
    }))
  },
  getChapterImageUrls: getMangaDexChapterImageUrls,
}
