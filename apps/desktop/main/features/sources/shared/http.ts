/** A response that arrived with a non-2xx status — distinct from a connection that failed outright. */
export class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    url: string,
  ) {
    super(`HTTP ${status} for ${url}`)
  }
}

export type QueryParams = Record<string, string | number | Array<string | number> | undefined>

/**
 * GET for the scrapers. Throws on a non-2xx status like axios did, so every caller's "no data"
 * branch still means a 200 with an unexpected body. An array param repeats its key as written
 * (`'contentRating[]': ['a','b']` → `contentRating[]=a&contentRating[]=b`), MangaDex's format.
 */
export async function httpGet(
  url: string,
  { params, headers, timeoutMs = 30_000 }: { params?: QueryParams; headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<Response> {
  const target = new URL(url)
  for (const [key, value] of Object.entries(params ?? {})) {
    for (const item of [value ?? []].flat()) target.searchParams.append(key, String(item))
  }
  const res = await fetch(target, { headers, signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new HttpStatusError(res.status, target.toString())
  return res
}

/** Why a request failed, for a log line: the socket error code (ECONNRESET) when there is one. */
export function failureReason(err: unknown): string {
  const cause = (err as { cause?: { code?: string } })?.cause
  return cause?.code ?? (err instanceof Error ? err.message : String(err))
}
