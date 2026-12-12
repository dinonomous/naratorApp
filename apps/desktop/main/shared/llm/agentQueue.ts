import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { toJsonSchema } from '@langchain/core/utils/json_schema'
import type { InteropZodType } from '@langchain/core/utils/types'
import { describeSchemaViolation, extractJson } from './jsonExtract'

/**
 * Model calls answered by a connected agent harness (Claude Code, Codex, …) instead of an API
 * (plan 23, in git history).
 *
 * Work the harness starts over MCP runs inside `withAgentScope`. An LLMService built inside that
 * scope enqueues each call here and awaits it like a network call; the harness pulls requests
 * (`next`), its model answers, and `submit` runs the same schema + accept check the API path runs.
 * Outside the scope nothing comes here. Electron-free: tools/checks/agentQueue.check.ts drives it.
 *
 * A request waits until it is answered, declined, cancelled with its run, or the app quits: no lease, no hold, no
 * idle timeout (plan 30, in git history). `next` always hands out the OLDEST waiting request, so a
 * harness that lost one (its turn ended, it restarted) gets the same one back by asking again.
 *
 * WORKER CLAIMS: several Claude Code subagents answering one chapter's vision batches at once pass a `worker` id.
 * Taking a request claims it, so another worker skips it and gets the next one; the same worker asking again gets
 * its own claim back. A claim older than CLAIM_STALE_MS is takeable by anyone, so a worker that died hides
 * nothing for long. No worker id (Codex, the serial path) = the plain oldest-first rule, claims ignored.
 */

export interface AgentOwner {
  /** The harness that started the work, as its MCP client names itself ("claude-code", "codex"). */
  harness: string
}

const ownerStore = new AsyncLocalStorage<AgentOwner>()

export function withAgentScope<T>(owner: AgentOwner, fn: () => T): T {
  return ownerStore.run(owner, fn)
}

/** Runs `fn` as the app itself: an LLMService built inside goes to its slot's provider, not the queue (the J4 API fallback). */
export function outsideAgentScope<T>(fn: () => T): T {
  return ownerStore.exit(fn)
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
  /** Rules for this call, shown to the harness ahead of the parts. Not a part: the API path sends it as a system message. */
  system?: string
}

export type Verdict = { ok: true; value: unknown } | { ok: false; errors: string[] }

export interface Answer {
  value: unknown
  /** The model the harness says answered, for the usage ledger. */
  model?: string
  /** Answered by the slot's API model (J4 fallback): that call already wrote its own ledger row. */
  viaApi?: boolean
}

export interface EnqueueInput {
  label: string
  slot: string
  scope?: AgentRequest['scope']
  output: AgentRequest['output']
  hints?: AgentRequest['hints']
  parts: AgentPart[]
  system?: string
  /** Schema + accept. A rejection goes back to the harness with these errors. */
  validate: (raw: unknown) => Verdict
  /** Plan 37 J4: asks the slot's API model the same question. Only `answerByFallback` runs it, never the queue itself. */
  fallback?: () => Promise<{ value: unknown; model?: string }>
  /** Answers tolerated before the call fails, like a model that never matched its schema. */
  attempts: number
  signal?: AbortSignal
}

/** `alreadyAnswered`: the J4 fallback got there first. Not an error; the harness just moves on to the next request. */
export type SubmitResult = { accepted: true } | { accepted: false; errors: string[]; attemptsLeft: number; alreadyAnswered?: true }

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
  fallback?: () => Promise<{ value: unknown; model?: string }>
  fallbackTried?: boolean
  attemptsLeft: number
  resolve: (answer: Answer) => void
  reject: (err: unknown) => void
  claim?: { worker: string; at: number }
}

// ponytail: fixed staleness, not a heartbeat. Long enough for one vision batch (~1 min with images); a dead
// worker's request waits this long before another worker picks it up. A live worker refreshes it by taking again.
export const CLAIM_STALE_MS = 5 * 60_000

/** Workers on two chapters at once must not answer each other's requests (plan 27; plan 30 in git history carries its rules). */
export type ChapterFilter = { seriesSlug: string; chapterNumber: number }

export interface AgentQueueOptions {
  now?: () => number
}

export function createAgentQueue(options: AgentQueueOptions = {}) {
  const now = options.now ?? Date.now
  const entries = new Map<string, Entry>()
  const waiters = new Set<() => void>()
  // J4: the last time ANY caller took or answered a request, so "no agent is there" is a whole-server fact.
  let lastActivity = now()
  // Ids the fallback answered, so a late submit gets "already answered" (bounded: a stale id past it is plain NOT_FOUND).
  const fallbackAnswered = new Set<string>()

  function wake(): void {
    for (const waiter of [...waiters]) waiter()
  }

  function settle(id: string): Entry | undefined {
    const entry = entries.get(id)
    entries.delete(id)
    return entry
  }

  /** The oldest waiting request that matches. Answered one at a time, in the order the pipeline asked. */
  function take(labels?: string[], chapter?: ChapterFilter, worker?: string): { request: AgentRequest; parts: AgentPart[] } | null {
    for (const entry of entries.values()) {
      if (labels?.length && !labels.includes(entry.request.label)) continue
      const { seriesSlug, chapterNumber } = entry.request.scope
      if (chapter && (seriesSlug !== chapter.seriesSlug || chapterNumber !== chapter.chapterNumber)) continue
      if (worker) {
        const { claim } = entry
        if (claim && claim.worker !== worker && now() - claim.at < CLAIM_STALE_MS) continue
        entry.claim = { worker, at: now() }
      }
      return { request: { ...entry.request }, parts: entry.parts }
    }
    return null
  }

  return {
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
            system: input.system,
            attempt: 1,
            createdAt,
          },
          parts: input.parts,
          validate: input.validate,
          fallback: input.fallback,
          attemptsLeft: Math.max(1, input.attempts),
          resolve: (answer) => (done(), resolve(answer)),
          reject: (err) => (done(), reject(err)),
        })
        wake()
      })
    },

    /**
     * The oldest waiting request (the same one until it is answered). Waits up to `waitMs` for one. `chapter` = only
     * that chapter's. `worker` = skip requests another worker claimed recently, and claim the one returned.
     */
    async next(
      labels?: string[],
      waitMs = 0,
      chapter?: ChapterFilter,
      worker?: string,
    ): Promise<{ request: AgentRequest; parts: AgentPart[] } | null> {
      const end = Date.now() + waitMs
      for (;;) {
        lastActivity = now()
        const got = take(labels, chapter, worker)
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
     * tries the same request again, until the attempts run out and the awaiting call fails.
     */
    submit(id: string, raw: unknown, model?: string): SubmitResult {
      lastActivity = now()
      const entry = entries.get(id)
      if (!entry && fallbackAnswered.has(id)) return { accepted: false, errors: [], attemptsLeft: 0, alreadyAnswered: true }
      if (!entry)
        throw new AgentQueueError(
          'NOT_FOUND',
          `No pending request ${id}: it was already answered, its run was cancelled, or the app restarted. Call next_request for what is waiting now`,
        )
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
      return { accepted: false, errors: verdict.errors, attemptsLeft: entry.attemptsLeft }
    },

    /**
     * J4: answers a waiting request with its API fallback, once. The answer passes the same `validate` an agent's would.
     * False = nothing to do (gone, no fallback, already tried) or an agent answered while the call was out; a failed
     * call or a rejected answer throws, and the request keeps waiting for an agent.
     */
    async answerByFallback(id: string): Promise<boolean> {
      const entry = entries.get(id)
      if (!entry?.fallback || entry.fallbackTried) return false
      entry.fallbackTried = true
      const answer = await entry.fallback()
      if (entries.get(id) !== entry) return false
      const verdict = entry.validate(answer.value)
      if (!verdict.ok) throw new Error(`the API model's answer failed ${entry.request.label}'s check: ${verdict.errors.join('; ')}`)
      settle(id)
      fallbackAnswered.add(id)
      if (fallbackAnswered.size > 200) fallbackAnswered.delete(fallbackAnswered.values().next().value as string)
      entry.resolve({ value: verdict.value, model: answer.model, viaApi: true })
      return true
    },

    /** When a caller last took or answered a request (ms). */
    lastActivityAt: () => lastActivity,

    /** The harness declines (refusal, too large, out of quota): the call fails the way a model failure does. */
    fail(id: string, reason: string): void {
      lastActivity = now()
      const entry = settle(id)
      if (!entry) throw new AgentQueueError('NOT_FOUND', `No pending request ${id}`)
      entry.reject(new Error(`The agent declined ${entry.request.label}: ${reason}`))
    },

    /** Fails everything waiting: the server was switched off or the app is quitting. */
    rejectAll(reason: string): void {
      for (const id of [...entries.keys()]) settle(id)?.reject(new Error(reason))
    },

    list() {
      const t = now()
      return [...entries.values()].map(({ request, claim }) => ({
        id: request.id,
        label: request.label,
        slot: request.slot,
        scope: request.scope,
        attempt: request.attempt,
        waitingSeconds: Math.round((t - request.createdAt) / 1000),
        /** The worker holding it, while its claim is fresh. */
        worker: claim && t - claim.at < CLAIM_STALE_MS ? claim.worker : undefined,
      }))
    },
  }
}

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

/** The app's one queue. Checks build their own with a fake clock. */
export const agentQueue = createAgentQueue()
