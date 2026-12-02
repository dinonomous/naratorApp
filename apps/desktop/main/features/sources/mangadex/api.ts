import { failureReason, httpGet, HttpStatusError, type QueryParams } from '../shared/http'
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

const NETWORK_RETRIES = 3
const API = 'https://api.mangadex.org'
const SITE = 'https://mangadex.org'
const CONTENT_RATINGS = ['safe', 'suggestive']
const titleUrl = (id: string) => `${SITE}/title/${id}`

type Locales = Record<string, string>
interface Relationship {
  type: string
  attributes?: { fileName?: string; name?: string }
}
/** The slice of a manga entry this file reads. */
interface Entry {
  id?: string
  attributes?: { title?: Locales }
  relationships?: Relationship[]
}
/** The slice of a feed (chapter) entry this file reads. */
interface FeedEntry {
  id?: string
  attributes?: { title?: string; externalUrl?: string; chapter?: string; publishAt?: string }
}
type SearchResult = { id: string; title: string; coverUrl: string; publicUrl: string }

/**
 * GET that retries when the connection itself fails (ECONNRESET / "socket hang
 * up" on a reused keep-alive socket, timeouts) — there is no response to act
 * on, and a fresh socket usually works. HTTP errors (4xx/5xx) are not retried.
 */
// `any`: vendor JSON, read defensively by each caller (validating it is audit F-11).
async function get(url: string, params?: QueryParams): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await (await httpGet(url, { params })).json()
    } catch (err) {
      if (err instanceof HttpStatusError || attempt >= NETWORK_RETRIES) throw err
      log.warn(`[mangadex] ${failureReason(err)} on ${url}, retry ${attempt}/${NETWORK_RETRIES - 1}`)
      await new Promise((r) => setTimeout(r, attempt * 500))
    }
  }
}

/** English title, else the first locale present. */
function getTitle(titleObj?: Locales): string {
  if (typeof titleObj !== 'object' || titleObj === null) {
    return ''
  }
  return titleObj.en || Object.values(titleObj)[0] || ''
}

/** English description, else the first locale present. */
function getDescription(descObj: Record<string, string> | undefined): string {
  if (!descObj || typeof descObj !== 'object') {
    return ''
  }
  return descObj.en || Object.values(descObj)[0] || ''
}

function extractCoverUrl(mangaId: string, relationships?: Relationship[]): string {
  if (!Array.isArray(relationships)) {
    return ''
  }
  const coverArt = relationships.find((r) => r.type === 'cover_art')
  if (!coverArt || !coverArt.attributes || !coverArt.attributes.fileName) {
    return ''
  }
  return `https://uploads.mangadex.org/covers/${mangaId}/${coverArt.attributes.fileName}.256.jpg`
}

function extractAuthor(relationships?: Relationship[]): string | null {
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

function extractGenres(tags?: { attributes?: { name?: Locales } }[]): string[] {
  if (!Array.isArray(tags)) {
    return []
  }
  return tags.map((tag) => getTitle(tag?.attributes?.name)).filter((name) => name.length > 0)
}

function mapStatus(status: string | null | undefined): 'ONGOING' | 'FINISHED' | null {
  if (!status) return null
  const lower = status.toLowerCase()
  if (lower === 'ongoing') return 'ONGOING'
  if (lower === 'completed') return 'FINISHED'
  return null
}

/** Manga entries as list rows; entries with no id, attributes or title are dropped. */
function toResults(data: Entry[]): SearchResult[] {
  return data
    .filter((item): item is Entry & { id: string } => Boolean(item?.id && item.attributes))
    .map((item) => ({
      id: item.id,
      title: getTitle(item.attributes?.title),
      coverUrl: extractCoverUrl(item.id, item.relationships),
      publicUrl: titleUrl(item.id),
    }))
    .filter((r) => r.title.length > 0)
}

export async function searchMangaDex(query: string): Promise<SearchResult[]> {
  const url = `${API}/manga`
  const params = {
    limit: 20,
    title: query,
    'includes[]': 'cover_art',
    'contentRating[]': CONTENT_RATINGS,
  }

  log.info(`[mangadex] Searching: ${query}`)
  const body = await get(url, params)

  if (!body || !Array.isArray(body.data)) {
    log.warn('[mangadex] Search returned no data')
    return []
  }

  const results = toResults(body.data)

  log.info(`[mangadex] Found ${results.length} results`)
  return results
}

export async function getMangaDexRanking(): Promise<SearchResult[]> {
  const url = `${API}/manga`
  const params = {
    limit: 20,
    'includes[]': 'cover_art',
    'contentRating[]': CONTENT_RATINGS,
    'order[followedCount]': 'desc',
  }

  log.info('[mangadex] Fetching popular manga')
  const body = await get(url, params)

  if (!body || !Array.isArray(body.data)) {
    log.warn('[mangadex] Ranking returned no data')
    return []
  }

  const results = toResults(body.data)

  log.info(`[mangadex] Found ${results.length} popular titles`)
  return results
}

export async function getMangaDexSeries(id: string): Promise<MangaDexSeries> {
  const url = `${API}/manga/${id}`
  const params = {
    'includes[]': ['artist', 'author', 'cover_art'],
  }

  log.info(`[mangadex] Fetching series: ${id}`)
  const body = await get(url, params)

  if (!body || !body.data || !body.data.attributes) {
    throw new Error(`Series not found: ${id}`)
  }

  const data = body.data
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
    publicUrl: titleUrl(id),
    author,
    description,
    genres,
    state,
  }
}

export async function getMangaDexChapters(id: string): Promise<MangaDexChapter[]> {
  const url = `${API}/manga/${id}/feed`
  const params = {
    limit: 500,
    'order[chapter]': 'asc',
    'translatedLanguage[]': 'en',
    'contentRating[]': CONTENT_RATINGS,
  }

  log.info(`[mangadex] Fetching chapters: ${id}`)
  // The feed is paged (500 max per request); long series have more entries than that.
  const feed: FeedEntry[] = []
  for (let offset = 0; ; offset += params.limit) {
    const body = await get(url, { ...params, offset })
    const page = body?.data
    if (!Array.isArray(page)) break
    feed.push(...page)
    if (page.length < params.limit || feed.length >= (body.total ?? 0)) break
  }

  // External chapters are links to another site (e.g. a publisher's reader);
  // MangaDex hosts no images for them, so they can't be imported.
  const hosted = feed.filter((item) => item?.id && item.attributes && !item.attributes.externalUrl)
  const external = feed.length - hosted.length
  if (hosted.length === 0 && external > 0) {
    throw new Error(
      `MangaDex lists ${external} English chapter${external === 1 ? '' : 's'} for this title, but all are hosted on another site, so they can't be imported.`,
    )
  }

  const chapters = hosted.map((item): MangaDexChapter => {
    const attributes = item.attributes!
    const number = attributes.chapter ? parseFloat(attributes.chapter) : 0
    return {
      id: item.id!,
      number: Number.isNaN(number) ? 0 : number,
      title: attributes.title || '',
      publishAtMillis: attributes.publishAt ? Date.parse(attributes.publishAt) : 0,
    }
  })

  // Two scanlation groups often upload the same chapter, but a series holds one
  // chapter per number (and the import page keys rows by number). Keep the
  // first copy the feed lists.
  // ponytail: first-listed wins; prefer the group already used for this series if the copies differ in quality.
  const seen = new Set<number>()
  const unique = chapters.filter((c) => !seen.has(c.number) && seen.add(c.number))
  if (unique.length < chapters.length) {
    log.info(`[mangadex] Dropped ${chapters.length - unique.length} duplicate upload(s) of the same chapter number`)
  }

  log.info(`[mangadex] Found ${unique.length} chapters`)
  return unique
}

export async function getMangaDexChapterImageUrls(chapterId: string): Promise<string[]> {
  const url = `${API}/at-home/server/${chapterId}`

  log.info(`[mangadex] Fetching chapter images: ${chapterId}`)
  const body = await get(url)

  if (!body || !body.chapter || !Array.isArray(body.chapter.data)) {
    throw new Error(`No images found for chapter: ${chapterId}`)
  }

  const baseUrl = body.baseUrl
  const hash = body.chapter.hash
  const filenames = body.chapter.data

  if (filenames.length === 0) {
    throw new Error(`No images found for chapter: ${chapterId}`)
  }

  const imageUrls = filenames.map((filename: string) => `${baseUrl}/data/${hash}/${filename}`)

  log.info(`[mangadex] Found ${imageUrls.length} image URLs`)
  return imageUrls
}
