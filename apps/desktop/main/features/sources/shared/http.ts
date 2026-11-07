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
 * Requests to one host at once, across every chapter being pulled: three chapters pulled together share these
 * instead of tripling the load on one site.
 */
const PER_HOST = 4
/** Times a 429 / 503 is retried before it is thrown. */
const BUSY_RETRIES = 3
/** A Retry-After longer than this is thrown at once: a silent ten-minute wait would look like a hang. */
const MAX_WAIT_MS = 60_000

interface Host {
  active: number
  waiting: Array<() => void>
  /** No request to this host starts before this time (ms epoch): set by a 429 / 503, for every caller. */
  cooldownUntil: number
}

const hosts = new Map<string, Host>()

function hostOf(name: string): Host {
  let host = hosts.get(name)
  if (!host) hosts.set(name, (host = { active: 0, waiting: [], cooldownUntil: 0 }))
  return host
}

/** Waits out the host's cooldown and for one of its slots. Every release wakes every waiter to re-check. */
async function acquire(host: Host): Promise<() => void> {
  for (;;) {
    const cooling = host.cooldownUntil - Date.now()
    if (cooling > 0) await new Promise((resolve) => setTimeout(resolve, cooling))
    else if (host.active >= PER_HOST) await new Promise<void>((resolve) => host.waiting.push(resolve))
    else break
  }
  host.active++
  return () => {
    host.active--
    const woken = host.waiting
    host.waiting = []
    for (const wake of woken) wake()
  }
}

/** Retry-After as milliseconds: delay-seconds or an HTTP date (RFC 9110 §10.2.3). Null when absent or unreadable. */
export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null
  const value = header.trim()
  if (/^\d+$/.test(value)) return Number(value) * 1000
  const at = Date.parse(value)
  return Number.isNaN(at) ? null : Math.max(0, at - now)
}

/**
 * GET for the scrapers. Throws on a non-2xx status like axios did, so every caller's "no data"
 * branch still means a 200 with an unexpected body. An array param repeats its key as written
 * (`'contentRating[]': ['a','b']` → `contentRating[]=a&contentRating[]=b`), MangaDex's format.
 *
 * Polite by default: at most PER_HOST requests to one host at once, app-wide. A 429 or 503 pauses EVERY
 * request to that host for its Retry-After (else 1s, 2s, 4s), then retries, so a rate limit is waited out
 * instead of hammered by the other downloads. The body is read inside the slot: for an image the body IS the
 * transfer, and releasing at the headers would not limit anything.
 */
export async function httpGet(
  url: string,
  { params, headers, timeoutMs = 30_000 }: { params?: QueryParams; headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<Response> {
  const target = new URL(url)
  for (const [key, value] of Object.entries(params ?? {})) {
    for (const item of [value ?? []].flat()) target.searchParams.append(key, String(item))
  }
  const host = hostOf(target.host)
  for (let attempt = 1; ; attempt++) {
    const release = await acquire(host)
    let res: Response
    let body: ArrayBuffer | null = null
    try {
      res = await fetch(target, { headers, signal: AbortSignal.timeout(timeoutMs) })
      if (res.ok) body = await res.arrayBuffer()
      else await res.body?.cancel()
    } finally {
      release()
    }
    if (body) return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })

    if ((res.status === 429 || res.status === 503) && attempt <= BUSY_RETRIES) {
      const wait = retryAfterMs(res.headers.get('retry-after')) ?? 1000 * 2 ** (attempt - 1)
      if (wait <= MAX_WAIT_MS) {
        host.cooldownUntil = Math.max(host.cooldownUntil, Date.now() + wait)
        console.warn(
          `[scrape] ${target.host} answered ${res.status}: pausing every request to it for ${(wait / 1000).toFixed(1)}s ` +
            `(retry ${attempt}/${BUSY_RETRIES})`,
        )
        continue
      }
    }
    throw new HttpStatusError(res.status, target.toString())
  }
}

/** Why a request failed, for a log line: the socket error code (ECONNRESET) when there is one. */
export function failureReason(err: unknown): string {
  const cause = (err as { cause?: { code?: string } })?.cause
  return cause?.code ?? (err instanceof Error ? err.message : String(err))
}
