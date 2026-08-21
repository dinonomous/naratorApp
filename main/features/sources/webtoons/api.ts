import axios from 'axios'
import * as cheerio from 'cheerio'
import log from '~/core/logger'

export interface WebtoonsSeries {
  titleNo: number
  title: string
  coverUrl: string
  publicUrl: string
  author: string | null
  description: string
  genres: string[]
  state: 'ONGOING' | 'FINISHED' | null
}

export interface WebtoonsChapter {
  episodeNo: number
  title: string
  viewerLink: string
  exposureDateMillis: number
}

// A mobile UA (what the upstream Kotlin source used, presumably fine from an actual
// Android app's network stack) makes webtoons.com redirect plain HTTP requests to
// m.webtoons.com's JS-rendered mobile page, whose markup none of the desktop
// selectors below match — verified live: search/details return zero results with
// a mobile UA and work correctly with a desktop one.
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

const axiosInstance = axios.create({
  timeout: 30000,
  headers: {
    'User-Agent': USER_AGENT,
  },
})

function normalizeLanguageCode(lang: string): string {
  if (lang === 'in') return 'id'
  if (lang === 'zh') return 'zh-hant'
  return lang
}

/** The mobile episodes API returns `viewerLink` as a site-relative path, not absolute. */
function resolvePageUrl(link: string): string {
  if (link.startsWith('http')) return link
  if (link.startsWith('//')) return 'https:' + link
  if (link.startsWith('/')) return 'https://webtoons.com' + link
  return link
}

function resolveImageUrl(src: string): string {
  if (src.startsWith('http')) return src
  if (src.startsWith('//')) return 'https:' + src
  if (!src.startsWith('/')) return src
  // Relative path - assume pstatic CDN
  if (src.includes('phinf')) {
    return 'https://webtoon-phinf.pstatic.net' + src
  }
  return 'https://webtoons.com' + src
}

/** Extract a single series from a webtoon list element (used by both search and ranking). */
function extractWebtoonFromElement(
  $el: any,
): { titleNo: number; title: string; coverUrl: string; publicUrl: string } | null {
  const href = $el.attr('href')
  if (!href) return null

  const titleNoMatch = href.match(/title_no=(\d+)/)
  if (!titleNoMatch) return null
  const titleNo = parseInt(titleNoMatch[1], 10)

  const titleText = $el.find('.title, .card_title').text().trim()
  if (!titleText) return null

  const coverSrc = $el.find('img').attr('src')
  const coverUrl = coverSrc ? resolveImageUrl(coverSrc) : ''

  const publicUrl = href.startsWith('http') ? href : `https://webtoons.com${href}`

  return {
    titleNo,
    title: titleText,
    coverUrl,
    publicUrl,
  }
}

export async function searchWebtoons(
  query: string,
  lang = 'en',
): Promise<{ titleNo: number; title: string; coverUrl: string; publicUrl: string }[]> {
  const normalizedLang = normalizeLanguageCode(lang)
  const url = `https://webtoons.com/${normalizedLang}/search?keyword=${encodeURIComponent(query)}`

  log.info(`[webtoons] Searching: ${query} (lang=${normalizedLang})`)
  const response = await axiosInstance.get(url)
  const $ = cheerio.load(response.data)

  const results: { titleNo: number; title: string; coverUrl: string; publicUrl: string }[] = []

  $('.webtoon_list li a, .card_wrap .card_item a').each((_, el) => {
    const extracted = extractWebtoonFromElement($(el))
    if (extracted) {
      results.push(extracted)
    }
  })

  log.info(`[webtoons] Found ${results.length} results`)
  return results
}

export async function getWebtoonsRanking(
  type: 'popular' | 'trending' | 'originals' = 'popular',
  lang = 'en',
): Promise<{ titleNo: number; title: string; coverUrl: string; publicUrl: string }[]> {
  const normalizedLang = normalizeLanguageCode(lang)
  const url = `https://webtoons.com/${normalizedLang}/ranking/${type}`

  log.info(`[webtoons] Fetching ${type} ranking (lang=${normalizedLang})`)
  const response = await axiosInstance.get(url)
  const $ = cheerio.load(response.data)

  const results: { titleNo: number; title: string; coverUrl: string; publicUrl: string }[] = []

  $('.webtoon_list li a, .card_wrap .card_item a').each((_, el) => {
    const extracted = extractWebtoonFromElement($(el))
    if (extracted) {
      results.push(extracted)
    }
  })

  log.info(`[webtoons] Found ${results.length} ${type} titles`)
  return results
}

export async function getWebtoonsSeries(
  titleNo: number,
  lang = 'en',
): Promise<WebtoonsSeries> {
  const normalizedLang = normalizeLanguageCode(lang)
  const url = `https://webtoons.com/${normalizedLang}/drama/placeholder/list?title_no=${titleNo}`

  log.info(`[webtoons] Fetching series: titleNo=${titleNo}`)
  const response = await axiosInstance.get(url)
  const $ = cheerio.load(response.data)

  let title = $('meta[property="og:title"]').attr('content') || ''
  if (!title) {
    title = $('h1.subj, h3.subj').text().trim()
  }

  let description = $('meta[property="og:description"]').attr('content') || ''
  if (!description) {
    description = $('#_asideDetail p.summary, .detail_header .summary').text().trim()
  }

  const coverUrl = $('meta[property="og:image"]').attr('content') || ''

  let author: string | null = $('meta[property="com-linewebtoon:webtoon:author"]').attr('content') || null
  if (!author || author === 'null') {
    const authorText = $('.detail_header .info .author, .author_area').first().text().trim()
    author = authorText || null
  }

  const genres: string[] = []
  $('.detail_header .info .genre').each((_, el) => {
    const text = $(el).text().trim()
    if (text) genres.push(text)
  })
  if (genres.length === 0) {
    $('h2.genre').each((_, el) => {
      const text = $(el).text().trim()
      if (text) genres.push(text)
    })
  }

  let state: 'ONGOING' | 'FINISHED' | null = null
  const dayInfoText = $('#_asideDetail p.day_info, .day_info').text().toUpperCase()
  if (dayInfoText.includes('UP') || dayInfoText.includes('EVERY') || dayInfoText.includes('NOUVEAU')) {
    state = 'ONGOING'
  } else if (dayInfoText.includes('END') || dayInfoText.includes('COMPLETED') || dayInfoText.includes('TERMINÉ')) {
    state = 'FINISHED'
  }

  const publicUrl = `https://webtoons.com/${normalizedLang}/drama/placeholder/list?title_no=${titleNo}`

  log.info(`[webtoons] Series loaded: ${title} (state=${state})`)

  return {
    titleNo,
    title,
    coverUrl,
    publicUrl,
    author,
    description,
    genres,
    state,
  }
}

export async function getWebtoonsChapters(titleNo: number): Promise<WebtoonsChapter[]> {
  const url = `https://m.webtoons.com/api/v1/webtoon/${titleNo}/episodes?pageSize=99999`

  log.info(`[webtoons] Fetching chapters: titleNo=${titleNo}`)
  const response = await axiosInstance.get(url)

  if (!response.data.result || !response.data.result.episodeList) {
    throw new Error(`No episodes found for titleNo=${titleNo}`)
  }

  const episodes = response.data.result.episodeList as Array<{
    episodeNo: number
    episodeTitle?: string
    viewerLink: string
    exposureDateMillis: number
  }>

  const chapters = episodes.map((ep) => ({
    episodeNo: ep.episodeNo,
    title: ep.episodeTitle || '',
    viewerLink: resolvePageUrl(ep.viewerLink),
    exposureDateMillis: ep.exposureDateMillis,
  }))

  chapters.sort((a, b) => a.episodeNo - b.episodeNo)

  log.info(`[webtoons] Found ${chapters.length} chapters`)
  return chapters
}

export async function getWebtoonsChapterImageUrls(viewerLink: string): Promise<string[]> {
  log.info(`[webtoons] Fetching chapter images: ${viewerLink}`)
  const response = await axiosInstance.get(viewerLink)
  const $ = cheerio.load(response.data)

  let imageUrls: string[] = []

  // Selector 1: div#_imageList > img
  $('div#_imageList > img').each((_, el) => {
    const $el = $(el)
    let src = $el.attr('data-url')
    if (!src) {
      const fallbackSrc = $el.attr('src')
      if (fallbackSrc && fallbackSrc.includes('webtoon-phinf.pstatic.net')) {
        src = fallbackSrc
      }
    }
    if (src) imageUrls.push(src)
  })

  if (imageUrls.length > 0) {
    log.info(`[webtoons] Found ${imageUrls.length} images via selector 1`)
    return imageUrls
  }

  // Selector 2: canvas[data-url]
  $('canvas[data-url]').each((_, el) => {
    const src = $(el).attr('data-url')
    if (src) imageUrls.push(src)
  })

  if (imageUrls.length > 0) {
    log.info(`[webtoons] Found ${imageUrls.length} images via selector 2`)
    return imageUrls
  }

  // Selector 3: img with pstatic URL
  $("img[src*='webtoon-phinf.pstatic.net'], img[data-url*='webtoon-phinf.pstatic.net']").each((_, el) => {
    const $el = $(el)
    let src = $el.attr('data-url')
    if (!src) {
      src = $el.attr('src')
    }
    if (src) imageUrls.push(src)
  })

  if (imageUrls.length === 0) {
    throw new Error(`No images found in chapter: ${viewerLink}`)
  }

  log.info(`[webtoons] Found ${imageUrls.length} images via selector 3`)
  return imageUrls
}
