/** A vendor's own wait is honoured up to this, so one header can't park a stage for an hour. */
const MAX_WAIT_MS = 120_000

/**
 * `Retry-After` as milliseconds: delay-seconds or an HTTP date (RFC 9110 §10.2.3), capped at two minutes.
 * Null when absent or unreadable; a date already past is a wait of 0. Import-free (tools/checks/remoteCall.check.ts).
 */
export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null
  const value = header.trim()
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now
  return Number.isNaN(ms) ? null : Math.min(MAX_WAIT_MS, Math.max(0, ms))
}
