import type { ChapterImageProvider, MangaSource } from './types'

type Lookup = (id: string) => MangaSource

/** Pure source choice; adapters keep their own API work. */
export function createChapterImageProvider(
  sourceId: string | null | undefined,
  viewerUrl: string,
  getSource: Lookup,
  generic: (url: string) => Promise<string[]>,
): ChapterImageProvider {
  const chosen = sourceId ?? sourceIdForViewerUrl(viewerUrl)
  if (chosen) {
    const source = getSource(chosen)
    return { sourceId: source.id, getImageUrls: () => source.getChapterImageUrls(viewerUrl) }
  }
  return { sourceId: null, getImageUrls: () => generic(viewerUrl) }
}

export function sourceIdForViewerUrl(viewerUrl: string): string | null {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(viewerUrl)) return 'mangadex'
  try {
    const host = new URL(viewerUrl).hostname
    if (host.includes('webtoons.com')) return 'webtoons'
    if (/asurascans\.com|asuracomic\.net/.test(host)) return 'asura'
  } catch {
    // An arbitrary malformed value receives the generic reader's normal URL error.
  }
  return null
}
