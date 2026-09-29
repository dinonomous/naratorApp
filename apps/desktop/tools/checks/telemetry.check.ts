/**
 * Self-check for the telemetry event mapping — the ONE function that decides
 * what leaves the machine for an `llm_calls` row. Electron-free; imports
 * telemetryEvents.ts by relative path, same convention as pkce.check.ts.
 */
import assert from 'node:assert/strict'
import { classifyError, llmCallEventId, toLlmCallEvent, type LlmCallEventInput } from '../../main/features/account/telemetryEvents'

const UUID_V8 = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

// A row shaped like a real `llm_calls` record, carrying fields the mapping
// must NOT forward (seriesSlug, chapterNumber) and an error message that
// contains a filesystem path.
const row: LlmCallEventInput & { seriesSlug: string; chapterNumber: number } = {
  id: 42,
  label: 'narrate',
  provider: 'openrouter',
  model: 'm/a',
  stage: 'narration',
  inputTokens: 100,
  outputTokens: 20,
  cachedTokens: 5,
  costUsd: 0.01,
  latencyMs: 800,
  ok: false,
  error: 'Timeout while reading /home/x/secret/path/chapter.png',
  createdAt: '2026-09-29 00:00:00',
  seriesSlug: 'my-series',
  chapterNumber: 12,
}

const event = toLlmCallEvent(row, 'device-1')
const propsJson = JSON.stringify(event.props)

assert.ok(!('seriesSlug' in event.props), 'seriesSlug must not be a props key')
assert.ok(!('chapterNumber' in event.props), 'chapterNumber must not be a props key')
assert.ok(!('error' in event.props), 'the raw error field must not be forwarded')
assert.ok(!propsJson.includes('my-series'), 'the series slug value must not leak anywhere in props')
assert.ok(!propsJson.includes('/home/x/secret/path'), 'the raw path must not leak anywhere in props')
assert.equal(event.props.errorClass, 'Timeout', 'errorClass only, derived from the error text')
assert.equal(event.name, 'llm_call')

// Event id: stable per (device, row), differs across rows and devices, RFC 4122 v8.
assert.equal(event.id, llmCallEventId('device-1', 42), 'toLlmCallEvent uses the same id function')
assert.equal(llmCallEventId('device-1', 42), llmCallEventId('device-1', 42), 'deterministic for the same (device, row)')
assert.notEqual(llmCallEventId('device-1', 43), llmCallEventId('device-1', 42), 'differs across rows')
assert.notEqual(llmCallEventId('device-2', 42), llmCallEventId('device-1', 42), 'differs across devices')
assert.ok(UUID_V8.test(llmCallEventId('device-1', 42)), 'matches the RFC 4122 UUID shape, version 8')

// classifyError: a short class only, never told apart by the caller's wording of the message.
assert.equal(classifyError(null), null)
assert.equal(classifyError(undefined), null)
assert.equal(classifyError('Rate limited: 429 Too Many Requests'), 'RateLimit')
assert.equal(classifyError('connect ETIMEDOUT 1.2.3.4:443'), 'Timeout')
assert.equal(classifyError('The user aborted a request'), 'Cancelled')
assert.equal(classifyError('fetch failed'), 'Network')
assert.equal(classifyError('401 Unauthorized'), 'Auth')
assert.equal(classifyError('Invalid JSON: unexpected token at position 0'), 'InvalidResponse')
assert.equal(classifyError('boom'), 'Error', 'unrecognised text still gets a class, never the raw text')

console.log('telemetry.check.ts: all assertions passed')
