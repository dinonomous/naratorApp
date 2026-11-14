import { COMIZY_ORIGIN } from '../comizy/urls'

/** Match the image host, never a substring in its path or query. */
export function imageDownloadHeaders(url: string, userAgent: string): Record<string, string> {
  const { hostname } = new URL(url)
  const headers: Record<string, string> = { 'User-Agent': userAgent }
  if (hostname === 'webtoon-phinf.pstatic.net') headers.Referer = 'https://www.webtoons.com/'
  if (hostname === 'cmzcdn.org' || hostname.endsWith('.cmzcdn.org')) headers.Referer = `${COMIZY_ORIGIN}/`
  return headers
}
