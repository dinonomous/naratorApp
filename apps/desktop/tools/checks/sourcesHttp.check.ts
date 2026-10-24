/**
 * The scrapers' GET (main/features/sources/shared/http.ts), against a local server.
 * Pins what the axios port must keep: MangaDex's repeated `key[]` params, a non-2xx status
 * thrown as HttpStatusError, and a dead socket thrown as something else (mangadex/api.ts
 * retries only the latter).
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { failureReason, httpGet, HttpStatusError } from '../../main/features/sources/shared/http'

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

  console.log('sourcesHttp.check.ts: all assertions passed')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
