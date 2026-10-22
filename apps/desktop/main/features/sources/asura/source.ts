import { MangaSource, SourceSearchResult, SourceSeriesDetails, SourceChapter } from '../types'
import { searchAsura, getAsuraPopular, getAsuraSeries, getAsuraChapters, getAsuraChapterImageUrls, AsuraSeries } from './api'

const toResult = (s: AsuraSeries): SourceSearchResult => ({
  externalId: s.slug,
  title: s.title,
  coverUrl: s.coverUrl,
  publicUrl: s.publicUrl,
})

export const asuraSource: MangaSource = {
  id: 'asura',
  name: 'Asura Scans',
  async search(query: string): Promise<SourceSearchResult[]> {
    return (await searchAsura(query)).map(toResult)
  },
  async browseDefault(): Promise<SourceSearchResult[]> {
    return (await getAsuraPopular()).map(toResult)
  },
  async getSeries(externalId: string): Promise<SourceSeriesDetails> {
    const series = await getAsuraSeries(externalId)
    return { ...toResult(series), author: series.author, description: series.description, genres: series.genres, state: series.state }
  },
  async getChapters(externalId: string): Promise<SourceChapter[]> {
    const chapters = await getAsuraChapters(externalId)
    return chapters.map((c) => ({
      externalId: String(c.number),
      number: c.number,
      title: '',
      viewerUrl: c.viewerUrl,
      uploadDateMillis: c.publishedAtMillis,
    }))
  },
  getChapterImageUrls: getAsuraChapterImageUrls,
}
