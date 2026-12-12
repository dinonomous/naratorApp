// Pins what a typecheck cannot see: a refresh that "timed out" under a blocked event loop must be retried with the
// SAME token (the server replays it inside 30 s), a token another writer already replaced must not be thrown away,
// `offline` must end without a click, and an offline-but-verified session must still start a run.
import assert from 'node:assert/strict'
import { OAuthError, type TokenResponse } from '../../main/features/account/oauth'
import { createOfflineRetrier, refreshWithRetry, sessionAllows } from '../../main/features/account/refresh'

const tok = (r: string): TokenResponse => ({ access_token: 'a', refresh_token: r, expires_in: 3600 }) as TokenResponse
const fast = { sleep: async () => {}, delays: [1, 1, 1] }

async function main(): Promise<void> {
  // 1. timeout, then success with the same token
  {
    const sent: string[] = []
    let stored = 'old'
    const out = await refreshWithRetry('old', {
      ...fast,
      readToken: () => stored,
      storeToken: (t) => (stored = t),
      refresh: async (t) => {
        sent.push(t)
        if (sent.length === 1) throw new OAuthError('network', 'aborted due to timeout')
        return tok('new')
      },
    })
    assert.deepEqual(sent, ['old', 'old'])
    assert.equal(out.refresh_token, 'new')
    assert.equal(stored, 'new')
  }
  // retries are bounded: 1 try + 3 retries, then the error surfaces
  {
    let calls = 0
    await assert.rejects(
      refreshWithRetry('old', {
        ...fast,
        readToken: () => 'old',
        storeToken: () => {},
        refresh: async () => {
          calls++
          throw new OAuthError('network', 'down')
        },
      }),
    )
    assert.equal(calls, 4)
  }
  // 2. invalid_grant after another writer stored a newer token: try the newer one once, don't give up
  {
    const sent: string[] = []
    let stored = 'old'
    await refreshWithRetry('old', {
      ...fast,
      readToken: () => stored,
      storeToken: (t) => (stored = t),
      refresh: async (t) => {
        sent.push(t)
        if (t === 'old') {
          stored = 'newer' // another launch stored it while we were waiting
          throw new OAuthError('invalid_grant', 'reused')
        }
        return tok('newest')
      },
    })
    assert.deepEqual(sent, ['old', 'newer'])
    assert.equal(stored, 'newest')
  }
  // invalid_grant with nothing newer (or a newer that also fails) surfaces, so the caller clears
  {
    const sent: string[] = []
    await assert.rejects(
      refreshWithRetry('old', {
        ...fast,
        readToken: () => 'newer',
        storeToken: () => {},
        refresh: async (t) => {
          sent.push(t)
          throw new OAuthError('invalid_grant', 'reused')
        },
      }),
      (e: unknown) => e instanceof OAuthError && e.code === 'invalid_grant',
    )
    assert.deepEqual(sent, ['old', 'newer'])
  }

  // 3. offline returns to signed_in by itself (fake timers, no retry() call from outside)
  {
    let state = 'signed_in'
    let attempts = 0
    const timers: Array<{ fn: () => void; ms: number }> = []
    const r = createOfflineRetrier({
      delays: [10, 20],
      attempt: async () => {
        attempts++
        if (attempts === 2) state = 'signed_in'
      },
      isOffline: () => state === 'offline',
      setTimer: (fn, ms) => timers.push({ fn, ms }) && timers.length,
      clearTimer: () => {},
    })
    state = 'offline'
    r.onState(state)
    r.onState(state) // repeated offline notifications must not stack timers
    assert.equal(timers.length, 1)
    timers.shift()!.fn()
    await new Promise((res) => setImmediate(res))
    assert.equal(attempts, 1)
    assert.equal(timers.length, 1) // still offline -> next backoff step
    assert.equal(timers[0].ms, 20)
    timers.shift()!.fn()
    await new Promise((res) => setImmediate(res))
    assert.equal(attempts, 2)
    assert.equal(state, 'signed_in')
    assert.equal(timers.length, 0) // stopped
  }

  // 4. start gate
  assert.equal(sessionAllows(true, 'offline', true), true)
  assert.equal(sessionAllows(true, 'offline', false), false)
  assert.equal(sessionAllows(true, 'signed_out', true), false)
  assert.equal(sessionAllows(true, 'signed_in', false), true)
  assert.equal(sessionAllows(false, 'signed_out', false), true)

  console.log('accountSession.check: ok')
}
void main()
