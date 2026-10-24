import type { Provider } from '../settings/slots'

/**
 * Why an online call failed, in words a caller (and the UI) can act on without parsing messages:
 * `auth` = fix the key, `quota` = top up, `rate` = slow down, `bad_request` = our input, `server` /
 * `network` / `timeout` = try again later.
 */
export type RemoteErrorKind = 'auth' | 'quota' | 'rate' | 'bad_request' | 'server' | 'network' | 'timeout'

export class RemoteError extends Error {
  constructor(
    readonly provider: Provider,
    readonly kind: RemoteErrorKind,
    /** HTTP status, or null when no response arrived. */
    readonly status: number | null,
    message: string,
  ) {
    super(message)
    this.name = 'RemoteError'
  }
}

export function kindForStatus(status: number): RemoteErrorKind {
  if (status === 401 || status === 403) return 'auth'
  if (status === 402) return 'quota'
  if (status === 429) return 'rate'
  if (status === 408) return 'timeout'
  if (status >= 500) return 'server'
  return 'bad_request'
}

/** The vendor's own reason from an error body (`{error:{message}}`, `{message}`, or text), which beats a status. */
export function vendorMessage(body: string): string {
  try {
    const json = JSON.parse(body) as { error?: { message?: string } | string; message?: string; detail?: string }
    const message = typeof json.error === 'string' ? json.error : (json.error?.message ?? json.message ?? json.detail)
    if (message) return String(message).slice(0, 300)
  } catch {
    // not JSON: fall through to the raw text
  }
  return body.trim().slice(0, 300) || 'no details'
}
