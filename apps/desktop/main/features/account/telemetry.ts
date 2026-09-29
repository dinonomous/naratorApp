import * as outboxRepo from '~/shared/db/repository/analyticsOutbox'
import * as llmCallsRepo from '~/shared/db/repository/llmCalls'
import * as settingsRepo from '~/shared/db/repository/appSettings'
import log from '~/core/logger'
import { apiFetch } from './api'
import { getDeviceId, getStatus } from './session'
import { toLlmCallEvent, type TelemetryEvent } from './telemetryEvents'

/**
 * Uploads usage telemetry: the `analytics_outbox` queue (app_started,
 * stage_completed/failed — see pipeline/run.ts and background.ts) plus the
 * `llm_calls` ledger, synced by an id watermark instead of a second write
 * path. `toLlmCallEvent` (telemetryEvents.ts) is the only place that decides
 * what a row is allowed to send.
 */

const TELEMETRY_ENABLED_KEY = 'telemetry.enabled'
const LLM_WATERMARK_KEY = 'telemetry.llmCallsSyncedTo'
const BATCH_SIZE = 200

export function getTelemetryEnabled(): boolean {
  const raw = settingsRepo.getSetting(TELEMETRY_ENABLED_KEY)
  return raw === undefined ? true : raw === 'true' // unset = on by default
}

export function setTelemetry(enabled: boolean): void {
  const wasOff = settingsRepo.getSetting(TELEMETRY_ENABLED_KEY) === 'false'
  settingsRepo.setSetting(TELEMETRY_ENABLED_KEY, String(enabled))
  // Only a real off→on jumps the watermark: calls made while opted out never
  // upload, but a redundant "on" must not skip history that was never opted out.
  if (enabled && wasOff) settingsRepo.setSetting(LLM_WATERMARK_KEY, String(llmCallsRepo.maxLlmCallId()))
}

/** No-op when telemetry is off, so every call site can fire-and-forget. Never throws. */
export function track(name: string, props?: Record<string, unknown>): void {
  if (!getTelemetryEnabled()) return
  try {
    outboxRepo.enqueue(name, props)
  } catch (err) {
    log.warn(`[telemetry] could not enqueue ${name}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function postEvents(events: TelemetryEvent[]): Promise<boolean> {
  if (events.length === 0) return true
  const res = await apiFetch('/v1/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(events),
  })
  return res.ok
}

async function flushOutbox(): Promise<void> {
  for (;;) {
    const batch = outboxRepo.takeBatch(BATCH_SIZE)
    if (batch.length === 0) return
    const events: TelemetryEvent[] = batch.map((row) => ({
      id: row.id,
      name: row.name,
      props: row.props ? (JSON.parse(row.props) as Record<string, unknown>) : {},
      clientTs: row.clientTs,
    }))
    if (!(await postEvents(events))) return // non-2xx or network error: stop, retry next flush
    outboxRepo.deleteIds(batch.map((row) => row.id))
    if (batch.length < BATCH_SIZE) return
  }
}

async function flushLlmCalls(): Promise<void> {
  const deviceId = getDeviceId()
  let watermark = Number(settingsRepo.getSetting(LLM_WATERMARK_KEY) ?? 0)
  for (;;) {
    const rows = llmCallsRepo.listLlmCallsAfter(watermark, BATCH_SIZE)
    if (rows.length === 0) return
    const events = rows.map((row) => toLlmCallEvent(row, deviceId))
    if (!(await postEvents(events))) return
    watermark = rows[rows.length - 1]!.id
    settingsRepo.setSetting(LLM_WATERMARK_KEY, String(watermark)) // advance only after a 2xx
    if (rows.length < BATCH_SIZE) return
  }
}

let flushing: Promise<void> | null = null

/** Guards against overlapping flushes — one in flight at a time. Never throws; logs a short line with no payloads. */
export function flush(): Promise<void> {
  if (!flushing) flushing = doFlush().finally(() => (flushing = null))
  return flushing
}

async function doFlush(): Promise<void> {
  // In dev with auth off there's usually no session — nothing to do, and that's fine.
  if (!getTelemetryEnabled() || getStatus().state !== 'signed_in') return
  try {
    await flushOutbox()
    await flushLlmCalls()
  } catch (err) {
    log.warn(`[telemetry] flush stopped: ${err instanceof Error ? err.message : String(err)}`)
  }
}
