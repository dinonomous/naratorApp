import { MangaSource, SourceSearchResult, SourceSeriesDetails, SourceChapter } from '../types'
import { searchWebtoons, getWebtoonsRanking, getWebtoonsSeries, getWebtoonsChapters, getWebtoonsChapterImageUrls } from './api'

export const webtoonsSource: MangaSource = {
  id: 'webtoons',
  name: 'Webtoons',
  async search(query: string): Promise<SourceSearchResult[]> {
    const results = await searchWebtoons(query)
    return results.map((r) => ({
      externalId: String(r.titleNo),
      title: r.title,
      coverUrl: r.coverUrl,
      publicUrl: r.publicUrl,
    }))
  },
  async browseDefault(): Promise<SourceSearchResult[]> {
    const results = await getWebtoonsRanking('popular')
    return results.map((r) => ({
      externalId: String(r.titleNo),
      title: r.title,
      coverUrl: r.coverUrl,
      publicUrl: r.publicUrl,
    }))
  },
  async getSeries(externalId: string): Promise<SourceSeriesDetails> {
    const titleNo = Number(externalId)
    const series = await getWebtoonsSeries(titleNo)
    return {
      externalId: String(series.titleNo),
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
    const titleNo = Number(externalId)
    const chapters = await getWebtoonsChapters(titleNo)
    return chapters.map((c) => ({
      externalId: String(c.episodeNo),
      number: c.episodeNo,
      title: c.title,
      viewerUrl: c.viewerLink,
      uploadDateMillis: c.exposureDateMillis,
    }))
  },
  getChapterImageUrls: getWebtoonsChapterImageUrls,
}
