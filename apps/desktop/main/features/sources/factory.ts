import type { ChapterImageProvider, ChapterSource } from './types'
import { isComizyUrl } from './comizy/urls'

type Lookup = (id: string) => ChapterSource

/** Pure source choice; adapters keep their own API work. */
export function createChapterImageProvider(
  sourceId: string | null | undefined,
  viewerUrl: string,
  getSource: Lookup,
  generic: (url: string) => Promise<string[]>,
): ChapterImageProvider {
  // A pasted URL may belong to a different site than the linked series.
  // Only opaque identifiers need the series' adapter as a fallback.
  let isUrl = false
  try {
    new URL(viewerUrl)
    isUrl = true
  } catch {
    // MangaDex and other adapter-specific identifiers are not full URLs.
  }
  const chosen = sourceIdForViewerUrl(viewerUrl) ?? (isUrl ? null : sourceId)
  if (chosen) {
    const source = getSource(chosen)
    return { sourceId: source.id, getImageUrls: () => source.getChapterImageUrls(viewerUrl) }
  }
  return { sourceId: null, getImageUrls: () => generic(viewerUrl) }
}

export function sourceIdForViewerUrl(viewerUrl: string): string | null {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(viewerUrl)) return 'mangadex'
  if (isComizyUrl(viewerUrl)) return 'comizy'
  try {
    const { hostname: host, protocol } = new URL(viewerUrl)
    if (protocol !== 'https:' && protocol !== 'http:') return null
    const belongsTo = (domain: string) => host === domain || host.endsWith(`.${domain}`)
    if (belongsTo('webtoons.com')) return 'webtoons'
    if (belongsTo('asurascans.com') || belongsTo('asuracomic.net')) return 'asura'
  } catch {
    // An arbitrary malformed value receives the generic reader's normal URL error.
  }
  return null
}
