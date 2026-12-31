import assert from 'node:assert/strict'
import { createRemoteCaller, type RemoteDeps, type RemoteUsage } from '../../main/shared/remote/call'
import { RemoteError, kindForStatus, vendorMessage } from '../../main/shared/remote/errors'
import { retryAfterMs } from '../../main/shared/remote/retryAfter'

/** A fake vendor: answers from a script, records what was asked, sleeps on a fake clock. */
function harness(script: Array<(init: RequestInit) => Response | Promise<Response>>) {
  let clock = 1_000_000
  const calls: { url: string; init: RequestInit }[] = []
  const booked: RemoteUsage[] = []
  const slept: number[] = []
  const deps: RemoteDeps = {
    fetch: async (url, init) => {
      calls.push({ url, init })
      const next = script.shift()
      if (!next) throw new Error('vendor called more often than scripted')
      return next(init)
    },
    getKey: () => 'sk-test',
    record: (u) => booked.push(u),
    sleep: async (ms) => {
      slept.push(ms)
      clock += ms
    },
    now: () => clock,
    random: () => 0,
  }
  return { call: createRemoteCaller(deps, { attempts: 3, baseMs: 100, maxMs: 1000 }), calls, booked, slept }
}

const json =
  (status: number, body: unknown, headers: Record<string, string> = {}) =>
  () =>
    new Response(JSON.stringify(body), { status, headers })
const request = {
  provider: 'openrouter' as const,
  path: '/audio/speech',
  body: { input: 'hi' },
  parse: (r: Response) => r.json() as Promise<{ ok: boolean }>,
  usage: { label: 'tts:speech', model: 'm' },
}

async function main() {
  // Success: the vendor's URL, auth header and JSON body; one ledger row.
  {
    const h = harness([json(200, { ok: true })])
    assert.deepEqual(await h.call(request), { ok: true })
    assert.equal(h.calls[0].url, 'https://openrouter.ai/api/v1/audio/speech')
    assert.equal((h.calls[0].init.headers as Record<string, string>).Authorization, 'Bearer sk-test')
    assert.equal(h.calls[0].init.method, 'POST')
    assert.equal(h.booked.length, 1)
    assert.equal(h.booked[0].ok, true)
  }

  // A 503 is retried with backoff, then succeeds: still exactly one ledger row.
  {
    const h = harness([json(503, { error: { message: 'busy' } }), json(200, { ok: true })])
    await h.call(request)
    assert.equal(h.calls.length, 2)
    assert.deepEqual(h.slept, [100])
    assert.equal(h.booked.length, 1)
  }

  // A 400 is our fault: not retried, typed, the vendor's reason in the message, booked as a failure.
  {
    const h = harness([json(400, { error: { message: 'unknown voice "zz"' } })])
    await assert.rejects(
      h.call(request),
      (e: unknown) => e instanceof RemoteError && e.kind === 'bad_request' && e.status === 400 && /unknown voice/.test(e.message),
    )
    assert.equal(h.calls.length, 1)
    assert.equal(h.booked[0].ok, false)
  }

  // 401 reads as `auth`, so the UI can say "fix your key".
  {
    const h = harness([json(401, { error: 'invalid key' })])
    await assert.rejects(h.call(request), (e: unknown) => e instanceof RemoteError && e.kind === 'auth')
  }

  // A 429 trips the vendor's shared cooldown for its Retry-After, and the NEXT call waits it out too.
  {
    const h = harness([json(429, {}, { 'retry-after': '2' }), json(200, { ok: true }), json(200, { ok: true })])
    await h.call(request)
    assert.deepEqual(h.slept, [2000], 'the retry waited the Retry-After')
    await h.call(request)
    assert.equal(h.slept.length, 1, 'cooldown already elapsed on the fake clock')
  }

  // Retries are bounded: the last failure is thrown and booked once.
  {
    const h = harness([json(502, {}), json(502, {}), json(502, {})])
    await assert.rejects(h.call(request), (e: unknown) => e instanceof RemoteError && e.kind === 'server')
    assert.equal(h.calls.length, 3)
    assert.equal(h.booked.length, 1)
  }

  // A timeout is typed `timeout` (and retried like any network failure).
  {
    const timeout = () => Promise.reject(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }))
    const h = harness([timeout, timeout, timeout])
    await assert.rejects(
      h.call({ ...request, timeoutMs: 5000 }),
      (e: unknown) => e instanceof RemoteError && e.kind === 'timeout' && /5s/.test(e.message),
    )
  }

  // Stop is the user's choice: thrown as-is, never retried, never booked.
  {
    const stop = new AbortController()
    const h = harness([() => (stop.abort(new Error('stopped')), Promise.reject(new Error('aborted')))])
    await assert.rejects(h.call({ ...request, signal: stop.signal }), /stopped/)
    assert.equal(h.calls.length, 1)
    assert.equal(h.booked.length, 0)
  }

  // Billed cost is read from the answer when the vendor reports it.
  {
    const h = harness([json(200, { ok: true, usage: { cost: 0.0042 } })])
    await h.call({
      ...request,
      parse: (r: Response) => r.json() as Promise<{ usage: { cost: number } }>,
      usage: { label: 'x', model: 'm', cost: (_r, v) => v.usage.cost },
    })
    assert.equal(h.booked[0].costUsd, 0.0042)
  }

  // An unreadable success body is a typed failure, not a crash, and is not retried.
  {
    const h = harness([() => new Response('<html>', { status: 200 })])
    await assert.rejects(h.call(request), (e: unknown) => e instanceof RemoteError && e.kind === 'server' && /unreadable/.test(e.message))
    assert.equal(h.calls.length, 1)
  }

  // Sarvam takes its key in its own header, at its REST origin.
  {
    const h = harness([json(200, { ok: true })])
    await h.call({ ...request, provider: 'sarvam', path: '/text-to-speech' })
    assert.equal(h.calls[0].url, 'https://api.sarvam.ai/text-to-speech')
    assert.equal((h.calls[0].init.headers as Record<string, string>)['api-subscription-key'], 'sk-test')
  }

  // OpenCode Go usage meters use the same remote guard: Bearer key, GET, REST base + /usage.
  {
    const h = harness([json(200, { ok: true })])
    await h.call({ ...request, provider: 'opencode', path: '/usage', body: undefined })
    assert.equal(h.calls[0].url, 'https://opencode.ai/inference/go/v1/usage')
    assert.equal((h.calls[0].init.headers as Record<string, string>).Authorization, 'Bearer sk-test')
    assert.equal(h.calls[0].init.method, 'GET')
  }
  {
    const prev = process.env.OPENCODE_USAGE_BASE_URL
    process.env.OPENCODE_USAGE_BASE_URL = 'https://usage.example.test/api/'
    try {
      const h = harness([json(200, { ok: true })])
      await h.call({ ...request, provider: 'opencode', path: '/usage', body: undefined })
      assert.equal(h.calls[0].url, 'https://usage.example.test/api/usage', 'base URL override is honoured')
    } finally {
      if (prev === undefined) delete process.env.OPENCODE_USAGE_BASE_URL
      else process.env.OPENCODE_USAGE_BASE_URL = prev
    }
  }

  assert.equal(retryAfterMs('3', 0), 3000)
  assert.equal(retryAfterMs(null, 0), null)
  assert.equal(retryAfterMs('9999', 0), 120_000, 'capped')
  assert.equal(retryAfterMs(new Date(10_000).toUTCString(), 0), 10_000)
  assert.equal(retryAfterMs(new Date(10_000).toUTCString(), 4_000), 6000, 'an HTTP date counts from now')
  assert.equal(retryAfterMs(new Date(1_000).toUTCString(), 4_000), 0, 'a date already past is no wait')
  assert.equal(retryAfterMs('soon', 0), null)

  // ElevenLabs answers an empty balance with a 401 and nests its reason in `detail` (plan 35).
  const quota = JSON.stringify({ detail: { status: 'quota_exceeded', message: 'This request exceeds your quota.' } })
  assert.equal(kindForStatus(401, quota), 'quota', 'quota_exceeded is a top-up, not a bad key')
  assert.equal(kindForStatus(401, JSON.stringify({ detail: { status: 'invalid_api_key', message: 'Invalid API key' } })), 'auth')
  assert.equal(kindForStatus(401), 'auth')
  assert.equal(vendorMessage(quota), 'This request exceeds your quota.')
  assert.equal(vendorMessage(JSON.stringify({ detail: 'plain' })), 'plain')

  console.log('remoteCall.check: ok')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
