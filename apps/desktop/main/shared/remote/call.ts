import { Cooldown } from '../llm/cooldown'
import { PROVIDER_LABELS, type Provider } from '../settings/slots'
import { RemoteError, kindForStatus, vendorMessage } from './errors'
import { REMOTE_PROVIDERS, type RemoteProviderId } from './providers'

/**
 * The one way the app calls an online vendor over HTTP (plan 20). Whatever the capability (speech, images,
 * catalogs), every such call gets the same behaviour from here:
 *
 * - the key from Settings (and with it the sign-in gate for paid calls),
 * - a per-request timeout merged with the caller's Stop,
 * - retries on 408/425/429/5xx with backoff, honouring `Retry-After`,
 * - one cooldown per vendor, so parallel calls that hit a 429 back off together instead of each spending a retry,
 * - a typed `RemoteError` (kind: auth / quota / rate / bad_request / server / network / timeout),
 * - one Usage-ledger row per call, on success or final failure. A Stop is the user's choice, not a failure: not booked.
 *
 * LangChain chat calls do NOT come through here: LLMService has its own retry ladder (thinking step-down,
 * structured-output fallback) that is chat-specific. They share the vendor list, the keys and `Cooldown`.
 *
 * Built by a factory with its dependencies injected: the app's instance (./index.ts) wires the real key
 * store and ledger, which import electron; tools/checks/remoteCall.check.ts wires stubs.
 */

export interface RemoteRequest<T> {
  provider: RemoteProviderId
  /** Appended to the vendor's base URL (providers.ts). */
  path: string
  /** Sent as JSON with POST; without one the request is a GET. */
  body?: unknown
  signal?: AbortSignal
  /** Overrides the vendor's default timeout for this request. */
  timeoutMs?: number
  /** Reads a successful response: JSON, bytes, base64, whatever the endpoint returns. A throw here is not retried. */
  parse: (response: Response) => Promise<T>
  /** The ledger row; omit for unbilled calls (catalogs). `cost` reads the billed USD when the vendor reports it; never estimated. */
  usage?: {
    label: string
    model: string
    cost?: (response: Response, value: T) => number | null | undefined
    /** What was asked, for the call trace (written only when NARATOR_TRACE_LLM is on); the response side is filled in here. */
    prompt?: { role: string; content: string }[]
    /** How a successful answer reads in the trace (bytes are never written). */
    describe?: (value: T) => string
  }
}

export interface RemoteUsage {
  label: string
  provider: Provider
  model: string
  ok: boolean
  latencyMs: number
  costUsd?: number
  error?: string
  trace?: { prompt: { role: string; content: string }[]; response: string }
}

export interface RemoteDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>
  getKey: (provider: Provider) => string
  record: (usage: RemoteUsage) => void
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  now: () => number
  random: () => number
  /** Retries are worth a line in main.log: a slow stage is otherwise unexplained. */
  warn?: (message: string) => void
}

export interface RetryPolicy {
  attempts: number
  baseMs: number
  maxMs: number
}

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504])

export type RemoteCall = <T>(request: RemoteRequest<T>) => Promise<T>

export function createRemoteCaller(deps: RemoteDeps, policy: RetryPolicy = { attempts: 3, baseMs: 1000, maxMs: 30_000 }): RemoteCall {
  const cooldowns = new Map<Provider, Cooldown>()
  const cooldownOf = (p: Provider) => cooldowns.get(p) ?? cooldowns.set(p, new Cooldown()).get(p)!
  const backoff = (attempt: number) => Math.min(policy.maxMs, policy.baseMs * 2 ** (attempt - 1)) * (1 + deps.random() * 0.25)

  return async function remoteCall<T>(req: RemoteRequest<T>): Promise<T> {
    const vendor = REMOTE_PROVIDERS[req.provider]
    const label = PROVIDER_LABELS[req.provider]
    // Throws naming the Settings row to fix (and enforces sign-in): not a call, so not booked.
    const key = deps.getKey(req.provider)
    const timeoutMs = req.timeoutMs ?? vendor.timeoutMs()
    const cooldown = cooldownOf(req.provider)
    const startedAt = deps.now()
    const callLabel = req.usage?.label ?? `${req.provider}${req.path}`
    const book = (ok: boolean, extra: { error?: string; costUsd?: number; response?: string } = {}) => {
      if (!req.usage) return
      const { response, ...rest } = extra
      deps.record({
        label: req.usage.label,
        provider: req.provider,
        model: req.usage.model,
        ok,
        latencyMs: deps.now() - startedAt,
        ...rest,
        ...(req.usage.prompt ? { trace: { prompt: req.usage.prompt, response: response ?? '' } } : {}),
      })
    }
    const fail = (err: RemoteError): never => {
      book(false, { error: err.message })
      throw err
    }

    for (let attempt = 1; ; attempt++) {
      req.signal?.throwIfAborted()
      const wait = cooldown.waitMs(deps.now())
      if (wait > 0) await deps.sleep(wait, req.signal)

      let response: Response
      try {
        const timeout = AbortSignal.timeout(timeoutMs)
        response = await deps.fetch(`${vendor.baseUrl()}${req.path}`, {
          method: req.body === undefined ? 'GET' : 'POST',
          headers: { ...vendor.auth(key), ...(req.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
          body: req.body === undefined ? undefined : JSON.stringify(req.body),
          signal: req.signal ? AbortSignal.any([req.signal, timeout]) : timeout,
        })
      } catch (err) {
        if (req.signal?.aborted) throw req.signal.reason ?? err
        const timedOut = (err as Error)?.name === 'TimeoutError'
        const error = new RemoteError(
          req.provider,
          timedOut ? 'timeout' : 'network',
          null,
          timedOut
            ? `${label} did not answer within ${Math.round(timeoutMs / 1000)}s`
            : `${label} unreachable: ${(err as Error)?.message ?? err}`,
        )
        if (attempt < policy.attempts) {
          const delay = backoff(attempt)
          deps.warn?.(`[remote] ${callLabel}: ${error.message}; retry in ${Math.round(delay / 1000)}s (${attempt}/${policy.attempts - 1})`)
          await deps.sleep(delay, req.signal)
          continue
        }
        return fail(error)
      }

      if (!response.ok) {
        const body = await response.text().catch(() => '')
        const error = new RemoteError(
          req.provider,
          kindForStatus(response.status, body),
          response.status,
          `${label} ${response.status}: ${vendorMessage(body)}`,
        )
        if (RETRYABLE.has(response.status) && attempt < policy.attempts) {
          const delay = retryAfterMs(response.headers.get('retry-after'), deps.now()) ?? backoff(attempt)
          deps.warn?.(`[remote] ${callLabel}: ${error.message}; retry in ${Math.round(delay / 1000)}s (${attempt}/${policy.attempts - 1})`)
          // A 429 is the vendor speaking to every call in flight, not just this one.
          if (response.status === 429) cooldown.trip(deps.now(), delay)
          else await deps.sleep(delay, req.signal)
          continue
        }
        return fail(error)
      }

      let value: T
      try {
        value = await req.parse(response)
      } catch (err) {
        return fail(
          err instanceof RemoteError
            ? err
            : new RemoteError(
                req.provider,
                'server',
                response.status,
                `${label} sent an unreadable answer: ${(err as Error)?.message ?? err}`,
              ),
        )
      }
      const cost = req.usage?.cost?.(response, value)
      book(true, {
        ...(typeof cost === 'number' && Number.isFinite(cost) ? { costUsd: cost } : {}),
        response: req.usage?.describe?.(value) ?? '',
      })
      return value
    }
  }
}

/** `Retry-After` as seconds or an HTTP date; null when absent or unreadable. Capped so a vendor can't park a stage for an hour. */
export function retryAfterMs(header: string | null, now: number): number | null {
  if (!header) return null
  const seconds = Number(header)
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, 120_000) : null
}
