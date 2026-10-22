export interface SourceSearchResult {
  externalId: string
  title: string
  coverUrl: string
  publicUrl: string
}

export interface SourceSeriesDetails {
  externalId: string
  title: string
  coverUrl: string
  publicUrl: string
  author: string | null
  description: string
  genres: string[]
  state: 'ONGOING' | 'FINISHED' | null
}

export interface SourceChapter {
  externalId: string
  number: number
  title: string
  viewerUrl: string
  uploadDateMillis: number
}

export interface MangaSource {
  id: string
  name: string
  search(query: string): Promise<SourceSearchResult[]>
  getSeries(externalId: string): Promise<SourceSeriesDetails>
  getChapters(externalId: string): Promise<SourceChapter[]>
  /** Resolves the ordered source images for one chapter the source owns. */
  getChapterImageUrls(viewerUrl: string): Promise<string[]>
  browseDefault?(): Promise<SourceSearchResult[]>
}

/** The small contract the import path needs. Catalog browsing remains on MangaSource. */
export interface ChapterImageProvider {
  sourceId: string | null
  getImageUrls(): Promise<string[]>
}
