import { COMIZY_ORIGIN } from '../comizy/urls'

/** Webtoons' image CDN answers 403 unless the request names the site as its referer. */
export const WEBTOONS_REFERER = 'https://www.webtoons.com/'

/** Match the image host, never a substring in its path or query. */
export function imageDownloadHeaders(url: string, userAgent: string): Record<string, string> {
  const { hostname } = new URL(url)
  const headers: Record<string, string> = { 'User-Agent': userAgent }
  if (hostname === 'webtoon-phinf.pstatic.net') headers.Referer = WEBTOONS_REFERER
  if (hostname === 'cmzcdn.org' || hostname.endsWith('.cmzcdn.org')) headers.Referer = `${COMIZY_ORIGIN}/`
  return headers
}
