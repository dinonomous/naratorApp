import { useEffect, useState } from 'react'
import { useRouter } from 'next/router'

/**
 * Reads one query-string parameter. Prefers `router.query`, but falls back
 * to parsing `window.location.search` directly once mounted client-side.
 *
 * Defensive against a real `output: 'export'` characteristic (this app must
 * build as a static export for the packaged Electron build — see
 * `renderer/next.config.js`): the exported HTML shell for a page has no
 * per-request query to embed, so `router.query` starts empty regardless of
 * the real URL. `router.query` normally catches up once the client router
 * parses `location.search` after hydration — this hook doesn't depend on
 * that timing and reads `location.search` itself as a fallback.
 */
export function useQueryParam(name: string): string | undefined {
  const router = useRouter()
  const [fallback, setFallback] = useState<string | undefined>(undefined)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    setFallback(params.get(name) ?? undefined)
  }, [name])

  const fromRouter = router.query[name]
  if (typeof fromRouter === 'string') return fromRouter
  // Once the router has parsed the URL it is the truth: a param a shallow
  // replace removed must read as gone, not as the value the page loaded with.
  return router.isReady ? undefined : fallback
}
