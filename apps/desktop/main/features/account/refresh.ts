import { OAuthError, type TokenResponse } from './oauth'

/**
 * The electron-free half of session.ts: how a refresh survives a blocked event loop and how `offline`
 * ends by itself. Everything impure (token store, fetch, timers) is passed in so
 * tools/checks/accountSession.check.ts can run it.
 */

/** Same-token retries after a timeout/network failure; inside the server's reuse window (300 s, apps/api auth.ts) it replays the answer. */
export const REFRESH_RETRY_MS = [2_000, 5_000, 10_000]
/** Offline auto-retry backoff; the last value repeats. */
export const OFFLINE_RETRY_MS = [30_000, 60_000, 120_000, 300_000, 600_000]

export interface RefreshDeps {
  readToken: () => string | null
  /** Stores the rotated token; called BEFORE the tokens are returned. */
  storeToken: (token: string) => void
  refresh: (token: string) => Promise<TokenResponse>
  sleep?: (ms: number) => Promise<void>
  delays?: number[]
}

export async function refreshWithRetry(token: string, deps: RefreshDeps): Promise<TokenResponse> {
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)))
  const delays = deps.delays ?? REFRESH_RETRY_MS
  let usedNewer = false
  for (let attempt = 0; ; attempt++) {
    try {
      const tokens = await deps.refresh(token)
      deps.storeToken(tokens.refresh_token)
      return tokens
    } catch (err) {
      if (err instanceof OAuthError && err.code === 'invalid_grant') {
        // Another launch (or an earlier attempt of ours) may have stored the rotated token; never clear that.
        const latest = deps.readToken()
        if (latest && latest !== token && !usedNewer) {
          usedNewer = true
          token = latest
          attempt--
          continue
        }
        throw err
      }
      if (!(err instanceof OAuthError && err.code === 'network') || attempt >= delays.length) throw err
      await sleep(delays[attempt])
    }
  }
}

/** Start gate and paid-call gate share one rule: a verified session riding out a blip is still allowed. */
export function sessionAllows(authRequired: boolean, state: string, verifiedThisLaunch: boolean): boolean {
  return !authRequired || state === 'signed_in' || (state === 'offline' && verifiedThisLaunch)
}

export interface OfflineRetrierDeps {
  /** One reconnect attempt (restoreSession). */
  attempt: () => Promise<void>
  isOffline: () => boolean
  delays?: number[]
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
}

/** `onState` on every state change; `nudge` on OS resume. Stops itself once no longer offline. */
export function createOfflineRetrier(deps: OfflineRetrierDeps) {
  const delays = deps.delays ?? OFFLINE_RETRY_MS
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  let timer: unknown = null
  let active = false
  let busy = false
  let step = 0

  function stop(): void {
    if (timer !== null) clearTimer(timer)
    timer = null
    active = false
    step = 0
  }
  function schedule(): void {
    timer = setTimer(() => void tick(), delays[Math.min(step++, delays.length - 1)])
  }
  async function tick(): Promise<void> {
    timer = null
    busy = true
    try {
      await deps.attempt()
    } catch {
      // the attempt already set the state and logged why
    } finally {
      busy = false
    }
    if (deps.isOffline() && active) schedule()
    else stop()
  }
  return {
    onState(state: string): void {
      if (state !== 'offline') stop()
      else if (!active) {
        active = true
        schedule()
      }
    },
    nudge(): void {
      if (!active || busy) return
      if (timer !== null) clearTimer(timer)
      timer = null
      void tick()
    },
    stop,
  }
}
