import axios from 'axios'
import log from '~/core/logger'

export interface MangaDexSeries {
  id: string
  title: string
  coverUrl: string
  publicUrl: string
  author: string | null
  description: string
  genres: string[]
  state: 'ONGOING' | 'FINISHED' | null
}

export interface MangaDexChapter {
  id: string
  number: number
  title: string
  publishAtMillis: number
}

const axiosInstance = axios.create({
  timeout: 30000,
})

/**
 * Extract English title from MangaDex's locale-keyed title object.
 * Falls back to the first available value if English is not present.
 */
function getTitle(titleObj: Record<string, string>): string {
  if (typeof titleObj !== 'object' || titleObj === null) {
    return ''
  }
  return titleObj.en || Object.values(titleObj)[0] || ''
}

/**
 * Extract English description from MangaDex's locale-keyed description object.
 * Falls back to the first available value if English is not present.
 */
function getDescription(descObj: Record<string, string> | undefined): string {
  if (!descObj || typeof descObj !== 'object') {
    return ''
  }
  return descObj.en || Object.values(descObj)[0] || ''
}

/**
 * Build cover URL from MangaDex's cover_art relationship.
 */
function extractCoverUrl(mangaId: string, relationships: any[]): string {
  if (!Array.isArray(relationships)) {
    return ''
  }
  const coverArt = relationships.find((r) => r.type === 'cover_art')
  if (!coverArt || !coverArt.attributes || !coverArt.attributes.fileName) {
    return ''
  }
  return `https://uploads.mangadex.org/covers/${mangaId}/${coverArt.attributes.fileName}.256.jpg`
}

/**
 * Extract author from MangaDex's author/artist relationships.
 */
function extractAuthor(relationships: any[]): string | null {
  if (!Array.isArray(relationships)) {
    return null
  }
  let author = relationships.find((r) => r.type === 'author')
  if (!author) {
    author = relationships.find((r) => r.type === 'artist')
  }
  if (author && author.attributes && author.attributes.name) {
    return author.attributes.name
  }
  return null
}

/**
 * Extract genres (tags) from MangaDex's tags array.
 */
function extractGenres(tags: any[]): string[] {
  if (!Array.isArray(tags)) {
    return []
  }
  return tags
    .filter((tag) => tag && tag.attributes && tag.attributes.name)
    .map((tag) => tag.attributes.name.en || Object.values(tag.attributes.name)[0] || '')
    .filter((name) => name.length > 0)
}

/**
 * Map MangaDex status to the standardized state enum.
 */
function mapStatus(status: string | null | undefined): 'ONGOING' | 'FINISHED' | null {
  if (!status) return null
  const lower = status.toLowerCase()
  if (lower === 'ongoing') return 'ONGOING'
  if (lower === 'completed') return 'FINISHED'
  return null
}

export async function searchMangaDex(
  query: string,
): Promise<{ id: string; title: string; coverUrl: string; publicUrl: string }[]> {
  const url = 'https://api.mangadex.org/manga'
  const params = {
    limit: 20,
    title: query,
    'includes[]': 'cover_art',
    'contentRating[]': ['safe', 'suggestive'],
  }

  log.info(`[mangadex] Searching: ${query}`)
  const response = await axiosInstance.get(url, { params })

  if (!response.data || !Array.isArray(response.data.data)) {
    log.warn('[mangadex] Search returned no data')
    return []
  }

  const results = response.data.data
    .filter((item: any) => item && item.id && item.attributes)
    .map((item: any) => ({
      id: item.id,
      title: getTitle(item.attributes.title),
      coverUrl: extractCoverUrl(item.id, item.relationships),
      publicUrl: `https://mangadex.org/title/${item.id}`,
    }))
    .filter((r: any) => r.title.length > 0)

  log.info(`[mangadex] Found ${results.length} results`)
  return results
}

export async function getMangaDexRanking(): Promise<
  { id: string; title: string; coverUrl: string; publicUrl: string }[]
> {
  const url = 'https://api.mangadex.org/manga'
  const params = {
    limit: 20,
    'includes[]': 'cover_art',
    'contentRating[]': ['safe', 'suggestive'],
    'order[followedCount]': 'desc',
  }

  log.info('[mangadex] Fetching popular manga')
  const response = await axiosInstance.get(url, { params })

  if (!response.data || !Array.isArray(response.data.data)) {
    log.warn('[mangadex] Ranking returned no data')
    return []
  }

  const results = response.data.data
    .filter((item: any) => item && item.id && item.attributes)
    .map((item: any) => ({
      id: item.id,
      title: getTitle(item.attributes.title),
      coverUrl: extractCoverUrl(item.id, item.relationships),
      publicUrl: `https://mangadex.org/title/${item.id}`,
    }))
    .filter((r: any) => r.title.length > 0)

  log.info(`[mangadex] Found ${results.length} popular titles`)
  return results
}

export async function getMangaDexSeries(id: string): Promise<MangaDexSeries> {
  const url = `https://api.mangadex.org/manga/${id}`
  const params = {
    'includes[]': ['artist', 'author', 'cover_art'],
  }

  log.info(`[mangadex] Fetching series: ${id}`)
  const response = await axiosInstance.get(url, { params })

  if (!response.data || !response.data.data || !response.data.data.attributes) {
    throw new Error(`Series not found: ${id}`)
  }

  const data = response.data.data
  const attributes = data.attributes

  const title = getTitle(attributes.title)
  const description = getDescription(attributes.description)
  const coverUrl = extractCoverUrl(id, data.relationships)
  const author = extractAuthor(data.relationships)
  const genres = extractGenres(attributes.tags)
  const state = mapStatus(attributes.status)

  log.info(`[mangadex] Series loaded: ${title} (state=${state})`)

  return {
    id,
    title,
    coverUrl,
    publicUrl: `https://mangadex.org/title/${id}`,
    author,
    description,
    genres,
    state,
  }
}

export async function getMangaDexChapters(id: string): Promise<MangaDexChapter[]> {
  const url = `https://api.mangadex.org/manga/${id}/feed`
  const params = {
    limit: 500,
    'order[chapter]': 'asc',
    'translatedLanguage[]': 'en',
    'contentRating[]': ['safe', 'suggestive'],
  }

  log.info(`[mangadex] Fetching chapters: ${id}`)
  const response = await axiosInstance.get(url, { params })

  if (!response.data || !Array.isArray(response.data.data)) {
    log.warn('[mangadex] No chapters found')
    return []
  }

  const chapters = response.data.data
    .filter((item: any) => {
      // Skip external chapters
      if (item.attributes && item.attributes.externalUrl) {
        return false
      }
      return item && item.id && item.attributes
    })
    .map((item: any) => {
      const attributes = item.attributes
      const number = attributes.chapter ? parseFloat(attributes.chapter) : 0
      const isNaN = Number.isNaN(number)
      return {
        id: item.id,
        number: isNaN ? 0 : number,
        title: attributes.title || '',
        publishAtMillis: attributes.publishAt ? Date.parse(attributes.publishAt) : 0,
      }
    })

  log.info(`[mangadex] Found ${chapters.length} chapters`)
  return chapters
}

export async function getMangaDexChapterImageUrls(chapterId: string): Promise<string[]> {
  const url = `https://api.mangadex.org/at-home/server/${chapterId}`

  log.info(`[mangadex] Fetching chapter images: ${chapterId}`)
  const response = await axiosInstance.get(url)

  if (!response.data || !response.data.chapter || !Array.isArray(response.data.chapter.data)) {
    throw new Error(`No images found for chapter: ${chapterId}`)
  }

  const baseUrl = response.data.baseUrl
  const hash = response.data.chapter.hash
  const filenames = response.data.chapter.data

  if (filenames.length === 0) {
    throw new Error(`No images found for chapter: ${chapterId}`)
  }

  const imageUrls = filenames.map((filename: string) => `${baseUrl}/data/${hash}/${filename}`)

  log.info(`[mangadex] Found ${imageUrls.length} image URLs`)
  return imageUrls
}
