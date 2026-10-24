import { httpGet } from '../shared/http'
import * as cheerio from 'cheerio'
import log from '~/core/logger'

/**
 * asurascans.com is an Astro site backed by a public JSON API, so this needs
 * neither cheerio selectors (like webtoons) nor puppeteer — everything comes
 * from api.asurascans.com. Series are keyed by slug; the site's own links carry
 * a trailing `-08677664` on the slug and the API accepts it either way, so
 * nothing here strips it.
 */

const API = 'https://api.asurascans.com/api'
const SITE = 'https://asurascans.com'

export interface AsuraSeries {
  slug: string
  title: string
  coverUrl: string
  publicUrl: string
  author: string | null
  description: string
  genres: string[]
  state: 'ONGOING' | 'FINISHED' | null
}

export interface AsuraChapter {
  number: number
  viewerUrl: string
  publishedAtMillis: number
}

interface RawSeries {
  slug: string
  title: string
  cover?: string
  description?: string
  author?: string
  artist?: string
  status?: string
  public_url?: string
  genres?: Array<{ name?: string }>
}

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
}

// `any`: vendor JSON, read defensively by each caller (validating it is audit F-11).
const getJson = async (url: string): Promise<any> => (await httpGet(url, { headers: HEADERS })).json()

/** Descriptions come back as HTML — cheerio both strips tags and decodes entities. */
const plainText = (html: string): string => cheerio.load(html).text().trim()

function mapSeries(raw: RawSeries): AsuraSeries {
  const status = (raw.status || '').toLowerCase()
  return {
    slug: raw.slug,
    title: raw.title,
    coverUrl: raw.cover || '',
    publicUrl: raw.public_url ? SITE + raw.public_url : `${SITE}/comics/${raw.slug}`,
    author: raw.author || raw.artist || null,
    description: raw.description ? plainText(raw.description) : '',
    genres: (raw.genres || []).map((g) => g.name || '').filter(Boolean),
    state: status === 'ongoing' ? 'ONGOING' : status === 'completed' ? 'FINISHED' : null,
  }
}

async function listSeries(params: string): Promise<AsuraSeries[]> {
  const body = await getJson(`${API}/series?${params}`)
  const data = (body?.data || []) as RawSeries[]
  return data.map(mapSeries)
}

export async function searchAsura(query: string): Promise<AsuraSeries[]> {
  log.info(`[asura] Searching: ${query}`)
  const results = await listSeries(`search=${encodeURIComponent(query)}`)
  log.info(`[asura] Found ${results.length} results`)
  return results
}

export async function getAsuraPopular(): Promise<AsuraSeries[]> {
  log.info('[asura] Fetching popular series')
  return listSeries('sort=popular')
}

export async function getAsuraSeries(slug: string): Promise<AsuraSeries> {
  log.info(`[asura] Fetching series: ${slug}`)
  const body = await getJson(`${API}/series/${encodeURIComponent(slug)}`)
  const raw = body?.series as RawSeries | undefined
  if (!raw) throw new Error(`Series not found on Asura Scans: ${slug}`)
  return mapSeries(raw)
}

export async function getAsuraChapters(slug: string): Promise<AsuraChapter[]> {
  log.info(`[asura] Fetching chapters: ${slug}`)
  const body = await getJson(`${API}/series/${encodeURIComponent(slug)}/chapters`)
  const data = (body?.data || []) as Array<{ number: number; published_at?: string }>
  const chapters = data.map((c) => ({
    number: c.number,
    viewerUrl: `${SITE}/comics/${slug}/chapter/${c.number}`,
    publishedAtMillis: c.published_at ? Date.parse(c.published_at) : 0,
  }))
  chapters.sort((a, b) => a.number - b.number)
  log.info(`[asura] Found ${chapters.length} chapters`)
  return chapters
}

/** `https://asurascans.com/comics/<slug>/chapter/<n>` -> `[slug, n]`. */
function parseChapterUrl(viewerUrl: string): { slug: string; number: string } {
  const match = new URL(viewerUrl).pathname.match(/\/(?:comics|series)\/([^/]+)\/chapter\/([^/]+)/)
  if (!match) throw new Error(`Not an Asura Scans chapter URL: ${viewerUrl}`)
  return { slug: match[1], number: match[2] }
}

export async function getAsuraChapterImageUrls(viewerUrl: string): Promise<string[]> {
  const { slug, number } = parseChapterUrl(viewerUrl)
  log.info(`[asura] Fetching chapter images: ${slug} #${number}`)
  const body = await getJson(`${API}/series/${slug}/chapters/${number}`)
  const data = body?.data
  if (data?.is_locked) {
    throw new Error(`Chapter ${number} of ${slug} is locked (early access / premium)`)
  }
  const pages = (data?.chapter?.pages || []) as Array<{ url?: string }>
  const urls = pages.map((p) => p.url || '').filter(Boolean)
  if (urls.length === 0) throw new Error(`No images found in chapter: ${viewerUrl}`)
  log.info(`[asura] Found ${urls.length} images`)
  return urls
}
