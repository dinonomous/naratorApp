import log from '~/core/logger'
import { remoteCall } from '~/shared/remote'
import { parseOpenCodeAllowance, type OpenCodeAllowance } from './allowanceParse'

/** Live OpenCode Go limit meters, or null when no Go key is configured or the endpoint is unavailable. */
export async function openCodeAllowance(): Promise<OpenCodeAllowance | null> {
  try {
    const body = await remoteCall({
      provider: 'opencode',
      path: '/usage',
      timeoutMs: 15_000,
      // Unbilled meter read: no Usage-ledger row.
      parse: (response) => response.json() as Promise<unknown>,
    })
    const parsed = parseOpenCodeAllowance(body)
    if (!parsed) log.warn('[usage] OpenCode Go usage response had an unexpected shape')
    return parsed
  } catch (err) {
    log.warn(`[usage] OpenCode Go allowance unavailable: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}
