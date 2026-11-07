/**
 * The scrapers' GET (main/features/sources/shared/http.ts), against a local server.
 * Pins what the axios port must keep: MangaDex's repeated `key[]` params, a non-2xx status
 * thrown as HttpStatusError, and a dead socket thrown as something else (mangadex/api.ts
 * retries only the latter). Then the politeness: at most 4 requests to one host at once, a 429
 * pausing EVERY request to that host for its Retry-After, an absurd Retry-After thrown at once,
 * and a 503 that never clears thrown after its retries.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { failureReason, httpGet, HttpStatusError, retryAfterMs } from '../../main/features/sources/shared/http'

async function politeness() {
  let active = 0
  let peak = 0
  let limitedHits = 0
  let busyHits = 0
  const started: Record<string, number> = {}
  const server = http.createServer((req, res) => {
    const path = req.url ?? ''
    started[path] = Date.now()
    if (path === '/limited' && limitedHits++ === 0) return void res.writeHead(429, { 'retry-after': '1' }).end()
    if (path === '/forever') return void res.writeHead(429, { 'retry-after': '120' }).end()
    if (path === '/busy') return void (busyHits++, res.writeHead(503, { 'retry-after': '0' }).end())
    active++
    peak = Math.max(peak, active)
    setTimeout(
      () => {
        active--
        res.writeHead(200).end(path)
      },
      path.startsWith('/slow') ? 100 : 0,
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    await Promise.all(Array.from({ length: 10 }, (_, i) => httpGet(`${base}/slow${i}`)))
    assert.equal(peak, 4, 'ten requests to one host run four at a time')

    // The 429 pauses the whole host: a request sent while it cools down starts only after the second.
    const t0 = Date.now()
    const limited = httpGet(`${base}/limited`)
    await new Promise((resolve) => setTimeout(resolve, 100))
    const bystander = httpGet(`${base}/bystander`)
    assert.equal(await (await limited).text(), '/limited', 'the 429 is retried and succeeds')
    assert.equal(await (await bystander).text(), '/bystander')
    assert.ok(Date.now() - t0 >= 950, 'the retry waited out Retry-After')
    assert.ok(started['/bystander'] - t0 >= 950, 'a request to the same host waited too')

    const before = Date.now()
    await assert.rejects(httpGet(`${base}/forever`), (e) => e instanceof HttpStatusError && e.status === 429)
    assert.ok(Date.now() - before < 500, 'a two-minute Retry-After is thrown, not slept on')

    await assert.rejects(httpGet(`${base}/busy`), (e) => e instanceof HttpStatusError && e.status === 503)
    assert.equal(busyHits, 4, 'a 503 is tried once and retried three times')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }

  assert.equal(retryAfterMs('7'), 7000)
  assert.equal(retryAfterMs(new Date(10_000).toUTCString(), 4_000), 6000, 'an HTTP date counts from now')
  assert.equal(retryAfterMs('soon'), null)
  assert.equal(retryAfterMs(null), null)
}

async function main() {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/missing')) return void res.writeHead(404).end()
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ url: req.url, ua: req.headers['user-agent'] }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  try {
    const res = await httpGet(`${base}/manga?fixed=1`, {
      params: { limit: 20, 'contentRating[]': ['safe', 'suggestive'], 'includes[]': 'cover_art', skip: undefined },
      headers: { 'User-Agent': 'narrator-check' },
    })
    const body = (await res.json()) as { url: string; ua: string }
    assert.equal(
      decodeURIComponent(body.url),
      '/manga?fixed=1&limit=20&contentRating[]=safe&contentRating[]=suggestive&includes[]=cover_art',
      'params append to the URL query as MangaDex expects; undefined is dropped',
    )
    assert.equal(body.ua, 'narrator-check')

    await assert.rejects(httpGet(`${base}/missing`), (err) => err instanceof HttpStatusError && err.status === 404)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }

  // The server is gone: the connection itself fails, the retryable kind. Which code depends on
  // whether undici reuses the keep-alive socket (UND_ERR_SOCKET) or dials anew (ECONNREFUSED).
  const err = await httpGet(base, { timeoutMs: 2000 }).catch((e: unknown) => e)
  assert.ok(err instanceof Error && !(err instanceof HttpStatusError), 'a refused connection is not an HTTP status')
  assert.match(failureReason(err), /^(UND_ERR_SOCKET|ECONNREFUSED|ECONNRESET)$/, 'the log line names the socket error')

  await politeness()
  console.log('sourcesHttp.check.ts: all assertions passed')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
