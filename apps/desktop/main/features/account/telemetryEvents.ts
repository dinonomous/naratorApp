// The event shapes sent to `POST /v1/events`, and THE mapping that decides
// what leaves the machine for an `llm_calls` row. Electron-free — only
// node:crypto — so tools/checks/telemetry.check.ts and apps/web's Playwright
// suite can import it directly by relative path, same convention as oauth.ts.
import { createHash } from 'node:crypto'

export interface TelemetryEvent {
  id: string
  name: string
  props: Record<string, unknown>
  clientTs: number
}

/**
 * Deterministic per-(device, row) UUID: sha256(`deviceId:llm:<rowId>`), with
 * the version nibble and RFC 4122 variant bits forced so it passes zod's
 * `z.uuid()`. Resending after a lost watermark then dedupes server-side
 * instead of minting a fresh row each time.
 */
export function llmCallEventId(deviceId: string, rowId: number): string {
  const bytes = createHash('sha256').update(`${deviceId}:llm:${rowId}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x80 // version 8
  bytes[8] = (bytes[8]! & 0x3f) | 0x80 // RFC 4122 variant
  const hex = Buffer.from(bytes).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Classifies an error's TEXT into a short label — NEVER the message itself, which can hold a file path. */
export function classifyError(error: string | null | undefined): string | null {
  if (!error) return null
  const text = error.toLowerCase()
  if (text.includes('rate limit') || text.includes('429')) return 'RateLimit'
  if (text.includes('timeout') || text.includes('timed out') || text.includes('etimedout')) return 'Timeout'
  if (text.includes('cancel') || text.includes('abort')) return 'Cancelled'
  if (text.includes('network') || text.includes('econnrefused') || text.includes('fetch failed')) return 'Network'
  if (text.includes('401') || text.includes('403') || text.includes('unauthorized') || text.includes('forbidden')) return 'Auth'
  if (text.includes('schema') || text.includes('invalid') || text.includes('parse')) return 'InvalidResponse'
  return 'Error'
}

/** SQLite's `current_timestamp` text (UTC, "YYYY-MM-DD HH:MM:SS") -> epoch ms. */
function toEpochMs(sqliteUtc: string): number {
  return new Date(`${sqliteUtc.replace(' ', 'T')}Z`).getTime()
}

/** The fields of an `llm_calls` row this mapping is allowed to read. Deliberately excludes seriesSlug/chapterNumber. */
export interface LlmCallEventInput {
  id: number
  label: string
  provider: string
  model: string
  stage: string | null
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  costUsd: number | null
  latencyMs: number
  ok: boolean
  error: string | null
  createdAt: string
}

/**
 * THE single mapping function that decides what leaves the machine for an
 * `llm_calls` row: it allowlists fields onto `props` rather than spreading
 * the row, so a new column on `llm_calls` (a series slug, a prompt snippet)
 * cannot leak here by accident — it has to be added to this list on purpose.
 */
export function toLlmCallEvent(row: LlmCallEventInput, deviceId: string): TelemetryEvent {
  return {
    id: llmCallEventId(deviceId, row.id),
    name: 'llm_call',
    props: {
      label: row.label,
      provider: row.provider,
      model: row.model,
      stage: row.stage,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cachedTokens: row.cachedTokens,
      costUsd: row.costUsd,
      latencyMs: row.latencyMs,
      ok: row.ok,
      errorClass: classifyError(row.error),
    },
    clientTs: toEpochMs(row.createdAt),
  }
}
