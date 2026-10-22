import { interruptibleSleep } from '../cancel'
import { recordUsage } from '../llm/usageTracker'
import { getApiKey } from '../settings'
import { createRemoteCaller } from './call'

/**
 * The app's `remoteCall`: the transport (./call.ts) wired to the real key store (with its sign-in gate) and the
 * Usage ledger. These two import electron, which is why they are injected here rather than imported by call.ts.
 */
export const remoteCall = createRemoteCaller({
  fetch: (url, init) => fetch(url, init),
  getKey: getApiKey,
  // Remote calls are not token-metered; the ledger's token columns stay 0 and cost carries the bill.
  record: (u) => recordUsage({ ...u, inputTokens: 0, outputTokens: 0, totalTokens: 0, cachedTokens: 0 }),
  sleep: interruptibleSleep,
  now: Date.now,
  random: Math.random,
  warn: (message) => console.warn(message),
})

export type { RemoteRequest } from './call'
export { RemoteError, type RemoteErrorKind } from './errors'
