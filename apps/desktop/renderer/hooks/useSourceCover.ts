import { useEffect, useState } from 'react'
import { reportError } from '@/lib/report'
import { getTrpc } from '@/lib/trpc'

// One fetch per series per session: the source's cover doesn't change while
// the app is open, and the lookup is a request to the source itself.
const covers = new Map<string, Promise<string | null>>()

/**
 * The series' cover as its SOURCE publishes it (the manhua's own art), falling
 * back to the app's generated thumbnail when the series has no linked source
 * or the source can't be reached.
 */
export function useSourceCover(
  series: { slug: string; sourceId: string | null; sourceExternalId: string | null; thumbnailUrl: string | null } | null,
) {
  const [cover, setCover] = useState<string | null>(null)
  const slug = series?.slug
  const sourceId = series?.sourceId
  const externalId = series?.sourceExternalId
  const fallback = series?.thumbnailUrl ?? null

  useEffect(() => {
    if (!slug) return
    if (!sourceId || !externalId) {
      setCover(fallback)
      return
    }
    let entry = covers.get(slug)
    if (!entry) {
      entry = getTrpc()
        .scrapers.getSeries.query({ sourceId, externalId })
        .then((d) => d.coverUrl || null)
        .catch((err) => {
          reportError('Could not fetch a series cover', err, { toast: false })
          return null
        })
      covers.set(slug, entry)
    }
    let live = true
    entry.then((url) => live && setCover(url ?? fallback))
    return () => {
      live = false
    }
  }, [slug, sourceId, externalId, fallback])

  return cover
}
