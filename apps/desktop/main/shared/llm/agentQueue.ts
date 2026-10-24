import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { toJsonSchema } from '@langchain/core/utils/json_schema'
import type { InteropZodType } from '@langchain/core/utils/types'
import { describeSchemaViolation, extractJson } from './jsonExtract'

/**
 * Model calls answered by a connected agent harness (Claude Code, Codex, …) instead of an API
 * (docs/plans/desktop/23-agent-harness-mcp.md).
 *
 * Work the harness starts over MCP runs inside `withAgentScope`. An LLMService built inside that
 * scope enqueues each call here and awaits it like a network call; the harness pulls requests
 * (`lease`), its model answers, and `submit` runs the same schema + accept check the API path runs.
 * Outside the scope nothing comes here. Electron-free: tools/checks/agentQueue.check.ts drives it.
 */

export interface AgentOwner {
  /** The harness that started the work, as its MCP client names itself ("claude-code", "codex"). */
  harness: string
}

const ownerStore = new AsyncLocalStorage<AgentOwner>()

export function withAgentScope<T>(owner: AgentOwner, fn: () => T): T {
  return ownerStore.run(owner, fn)
}

/** Set while running work an agent started; every await inside that work keeps it. */
export function currentAgent(): AgentOwner | undefined {
  return ownerStore.getStore()
}

/** Same shape as LLMService's ContentPart (kept local: llmService imports electron, this file must not). */
export type AgentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

export interface AgentRequest {
  id: string
  /** Which call this is: vision, narrate, tag, castResolve, summary, outro, intro, thumbnail:… */
  label: string
  slot: string
  scope: { seriesSlug?: string; chapterNumber?: number; stage?: string }
  output: { kind: 'text' } | { kind: 'json'; schema: unknown }
  /** What the API model would have been sent. Informational: a harness exposes no sampling knobs. */
  hints?: { temperature?: number; thinking?: string }
  /** 1-based; above 1 after a rejected answer. */
  attempt: number
  createdAt: number
}

export type Verdict = { ok: true; value: unknown } | { ok: false; errors: string[] }

export interface Answer {
  value: unknown
  /** The model the harness says answered, for the usage ledger. */
  model?: string
}

export interface EnqueueInput {
  label: string
  slot: string
  scope?: AgentRequest['scope']
  output: AgentRequest['output']
  hints?: AgentRequest['hints']
  parts: AgentPart[]
  /** Schema + accept. A rejection goes back to the harness with these errors. */
  validate: (raw: unknown) => Verdict
  /** Answers tolerated before the call fails, like a model that never matched its schema. */
  attempts: number
  signal?: AbortSignal
}

export type SubmitResult = { accepted: true } | { accepted: false; errors: string[]; attemptsLeft: number }

export class AgentQueueError extends Error {
  constructor(
    readonly code: 'NOT_FOUND',
    message: string,
  ) {
    super(message)
  }
}

interface Entry {
  request: AgentRequest
  parts: AgentPart[]
  validate: (raw: unknown) => Verdict
  attemptsLeft: number
  leasedUntil: number | null
  /** When the request last became free to take (created, or its lease ran out): the idle clock's floor. */
  freeSince: number
  resolve: (answer: Answer) => void
  reject: (err: unknown) => void
}

export interface AgentQueueOptions {
  now?: () => number
  /** No contact from any harness this long while a request waits untaken → that call fails. */
  idleMs?: number
  /** A taken request returns to the queue when unanswered this long. */
  leaseMs?: number
}

export function createAgentQueue(options: AgentQueueOptions = {}) {
  const now = options.now ?? Date.now
  const idleMs = options.idleMs ?? 5 * 60_000
  const leaseMs = options.leaseMs ?? 10 * 60_000
  const entries = new Map<string, Entry>()
  const waiters = new Set<() => void>()
  let lastContact = 0
  let holdUntil = 0

  function wake(): void {
    for (const waiter of [...waiters]) waiter()
  }

  function settle(id: string): Entry | undefined {
    const entry = entries.get(id)
    entries.delete(id)
    return entry
  }

  function take(labels?: string[]): { request: AgentRequest; parts: AgentPart[] } | null {
    const t = now()
    for (const entry of entries.values()) {
      if (entry.leasedUntil !== null && entry.leasedUntil > t) continue
      if (labels?.length && !labels.includes(entry.request.label)) continue
      entry.leasedUntil = t + leaseMs
      return { request: { ...entry.request }, parts: entry.parts }
    }
    return null
  }

  return {
    /** Any call from a harness. The idle clock counts from the last one. */
    touch(): void {
      lastContact = now()
    },

    /** Stops the idle clock while the user and the harness talk. */
    hold(minutes: number): number {
      holdUntil = now() + minutes * 60_000
      return holdUntil
    },

    enqueue(input: EnqueueInput): Promise<Answer> {
      return new Promise<Answer>((resolve, reject) => {
        if (input.signal?.aborted) return reject(input.signal.reason)
        const id = randomUUID()
        const createdAt = now()
        const onAbort = () => {
          if (settle(id)) reject(input.signal!.reason)
        }
        input.signal?.addEventListener('abort', onAbort, { once: true })
        const done = () => input.signal?.removeEventListener('abort', onAbort)
        entries.set(id, {
          request: {
            id,
            label: input.label,
            slot: input.slot,
            scope: input.scope ?? {},
            output: input.output,
            hints: input.hints,
            attempt: 1,
            createdAt,
          },
          parts: input.parts,
          validate: input.validate,
          attemptsLeft: Math.max(1, input.attempts),
          leasedUntil: null,
          freeSince: createdAt,
          resolve: (answer) => (done(), resolve(answer)),
          reject: (err) => (done(), reject(err)),
        })
        wake()
      })
    },

    /** The next request, leased to the caller. Waits up to `waitMs` for one to arrive. */
    async lease(labels?: string[], waitMs = 0): Promise<{ request: AgentRequest; parts: AgentPart[] } | null> {
      const end = Date.now() + waitMs
      for (;;) {
        const got = take(labels)
        if (got) return got
        const remaining = end - Date.now()
        if (remaining <= 0) return null
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer)
            waiters.delete(done)
            resolve()
          }
          const timer = setTimeout(done, remaining)
          waiters.add(done)
        })
      }
    },

    /**
     * Checks an answer. Accepted → the awaiting call resolves. Rejected → the harness gets the errors and
     * keeps the lease to try again, until the attempts run out and the awaiting call fails.
     */
    submit(id: string, raw: unknown, model?: string): SubmitResult {
      const entry = entries.get(id)
      if (!entry)
        throw new AgentQueueError('NOT_FOUND', `No pending request ${id}: it was answered, cancelled, timed out, or the app restarted`)
      const verdict = entry.validate(raw)
      if (verdict.ok) {
        settle(id)
        entry.resolve({ value: verdict.value, model })
        return { accepted: true }
      }
      entry.attemptsLeft -= 1
      if (entry.attemptsLeft <= 0) {
        settle(id)
        entry.reject(new Error(`The agent's answer never matched what ${entry.request.label} needs: ${verdict.errors.join('; ')}`))
        return { accepted: false, errors: verdict.errors, attemptsLeft: 0 }
      }
      entry.request.attempt += 1
      entry.leasedUntil = now() + leaseMs
      return { accepted: false, errors: verdict.errors, attemptsLeft: entry.attemptsLeft }
    },

    /** The harness declines (refusal, too large, out of quota): the call fails the way a model failure does. */
    fail(id: string, reason: string): void {
      const entry = settle(id)
      if (!entry) throw new AgentQueueError('NOT_FOUND', `No pending request ${id}`)
      entry.reject(new Error(`The agent declined ${entry.request.label}: ${reason}`))
    },

    /** Returns expired leases to the queue and fails requests nobody has come for. */
    sweep(): void {
      const t = now()
      for (const [id, entry] of entries) {
        if (entry.leasedUntil !== null) {
          if (entry.leasedUntil > t) continue
          entry.leasedUntil = null
          entry.freeSince = t
          wake()
        }
        if (t < holdUntil) continue
        if (t - Math.max(lastContact, entry.freeSince) < idleMs) continue
        settle(id)
        entry.reject(new Error(`The agent stopped answering (no contact for ${Math.round(idleMs / 60_000)} min)`))
      }
    },

    /** Fails everything waiting: the server was switched off or the app is quitting. */
    rejectAll(reason: string): void {
      for (const id of [...entries.keys()]) settle(id)?.reject(new Error(reason))
    },

    list() {
      const t = now()
      return [...entries.values()].map(({ request, leasedUntil }) => ({
        id: request.id,
        label: request.label,
        slot: request.slot,
        scope: request.scope,
        attempt: request.attempt,
        leased: leasedUntil !== null && leasedUntil > t,
        ageSeconds: Math.round((t - request.createdAt) / 1000),
      }))
    },

    get lastContact(): number {
      return lastContact
    },
  }
}

export type AgentQueue = ReturnType<typeof createAgentQueue>

// --- the checks an answer must pass: the API path's, applied to the harness's answer ------------------

/**
 * The schema passed but the call's own `accept` check did not. That check knows what is wrong (a missing
 * panel, a span outside the chapter) but only answers yes/no, so the harness is told where to look rather
 * than the API path's "it was empty", which misleads when one entry of six is missing.
 */
const CONTENT_REJECTED =
  "the JSON matches the schema, but its content failed this request's own check: usually an entry missing for " +
  'one of the labelled items, an empty list, or a reference (panel, chapter, id) that is not in the prompt. ' +
  "Re-read the prompt's rules and answer every item it asks for."

export function checkText(raw: unknown): Verdict {
  if (typeof raw === 'string' && raw.trim()) return { ok: true, value: raw }
  return { ok: false, errors: ['this request wants plain text in `output`, not empty and not JSON'] }
}

export function checkJson<T extends Record<string, unknown>>(
  schema: InteropZodType<T>,
  raw: unknown,
  accept?: (value: T) => boolean,
): Verdict {
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '')
  const value = extractJson(schema, text)
  if (!value) return { ok: false, errors: [describeSchemaViolation(schema, text)] }
  if (accept && !accept(value)) return { ok: false, errors: [CONTENT_REJECTED] }
  return { ok: true, value }
}

/** The schema as JSON Schema, which is what the harness reads. */
export function jsonSchemaOf(schema: InteropZodType): unknown {
  return toJsonSchema(schema)
}

/** The app's one queue. Checks build their own with a fake clock and call `sweep` by hand. */
export const agentQueue = createAgentQueue()
const sweeper = setInterval(() => agentQueue.sweep(), 5_000)
sweeper.unref?.()
