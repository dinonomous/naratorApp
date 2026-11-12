// D-4: the transport retry loop and the structured-output fallbacks, pinned with a stub model (no key, no network).
// What a regression here costs: paid calls repeated after Stop, a 429 burst failing a stage, or an empty answer
// accepted as success.
import assert from 'node:assert/strict'
import { z } from 'zod'
import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages'
import { CancelledError, isCancelled } from '../../main/shared/cancel'
import { Cooldown } from '../../main/shared/llm/cooldown'
import { callWithRetry, rateLimitSleepSeconds, type RetryContext } from '../../main/shared/llm/retry'
import {
  generateNativeStructured,
  generateSchemaInPrompt,
  generateText,
  isSchemaIgnored,
  isSchemaUnsupported,
  messageContentToText,
  type StructuredContext,
} from '../../main/shared/llm/structured'
import type { OffStep } from '../../main/shared/llm/reasoning'
import { createAgentQueue } from '../../main/shared/llm/agentQueue'
import { toMcpContent } from '../../main/mcp/content'

const instant = async () => {}

function ctx(over: Partial<RetryContext> = {}): RetryContext & { steps: [OffStep, OffStep][] } {
  const steps: [OffStep, OffStep][] = []
  return {
    rateLimit: new Cooldown(),
    budgets: { failures: 3, rateLimits: 2 },
    offStep: () => null,
    onStepDown: (from, to) => steps.push([from, to]),
    sleep: instant,
    steps,
    ...over,
  }
}

async function counted(fail: (n: number) => unknown) {
  let calls = 0
  const fn = async () => {
    calls++
    const f = fail(calls)
    if (f) throw f
    return 'ok'
  }
  return { fn, calls: () => calls }
}

async function retryChecks() {
  // Success, and a transient failure that recovers.
  let c = await counted(() => null)
  assert.equal(await callWithRetry(ctx(), c.fn), 'ok')
  c = await counted((n) => (n < 3 ? new Error('socket hang up') : null))
  assert.equal(await callWithRetry(ctx(), c.fn), 'ok')
  assert.equal(c.calls(), 3)

  // Transport failures stop at the budget (3 attempts), and the last error is the one thrown.
  c = await counted((n) => new Error(`boom ${n}`))
  await assert.rejects(callWithRetry(ctx(), c.fn), /boom 3/)
  assert.equal(c.calls(), 3)

  // 429s have their own, separate budget (2 retries = 3 attempts) and trip the shared cooldown.
  const rl = ctx()
  c = await counted(() => new Error('429 Too Many Requests, retry in 7s'))
  await assert.rejects(callWithRetry(rl, c.fn), /429/)
  assert.equal(c.calls(), 3)
  assert.ok(rl.rateLimit.waitMs(Date.now()) > 6000, 'the cooldown carries the provider hint')
  assert.equal(rateLimitSleepSeconds('retry in 7s'), 8)
  assert.equal(rateLimitSleepSeconds('no hint'), 15)

  // Stop: never retried, never spends another call, and surfaces as a cancel by type.
  const stop = new AbortController()
  c = await counted(() => {
    stop.abort(new CancelledError())
    return new DOMException('The operation was aborted', 'AbortError')
  })
  await assert.rejects(callWithRetry(ctx({ signal: stop.signal }), c.fn), (e) => isCancelled(e))
  assert.equal(c.calls(), 1, 'an aborted call is not a failure to retry')
  const done = new AbortController()
  done.abort(new CancelledError())
  c = await counted(() => null)
  await assert.rejects(callWithRetry(ctx({ signal: done.signal }), c.fn), (e) => isCancelled(e))
  assert.equal(c.calls(), 0, 'already stopped: no call is made at all')

  // A call that "succeeds" with a partial answer after Stop (the stream path ends quietly) is still a cancel.
  const late = new AbortController()
  await assert.rejects(
    callWithRetry(ctx({ signal: late.signal }), async () => {
      late.abort(new CancelledError())
      return 'partial'
    }),
    (e) => isCancelled(e),
  )

  // The thinking ladder: a refusal of "off" steps down WITHOUT spending the failure budget.
  const ladder = ctx({ offStep: () => 'none', budgets: { failures: 1, rateLimits: 0 } })
  c = await counted((n) => (n === 1 ? new Error('400 Reasoning is mandatory') : null))
  assert.equal(await callWithRetry(ladder, c.fn), 'ok')
  assert.deepEqual(ladder.steps, [['none', 'minimal']])
}

const schema = z.object({ items: z.array(z.string()) })
const accept = (v: { items: string[] }) => v.items.length > 0

function stubContext(opts: { structured?: (n: number) => { raw: AIMessage; parsed: unknown }; plain?: (prompt: string) => string }) {
  const prompts: string[] = []
  const calls: BaseMessage[][] = []
  const nativeCalls: BaseMessage[][] = []
  let structuredCalls = 0
  const context: StructuredContext = {
    llm: {
      invoke: async (msgs: unknown) => {
        const list = msgs as BaseMessage[]
        calls.push(list)
        const text = list[list.length - 1].content as string
        prompts.push(typeof text === 'string' ? text : JSON.stringify(text))
        return new AIMessage(opts.plain?.(prompts[prompts.length - 1]) ?? '')
      },
      withStructuredOutput: () => ({
        invoke: async (msgs: BaseMessage[]) => (nativeCalls.push(msgs), opts.structured!(++structuredCalls)),
      }),
    } as unknown as StructuredContext['llm'],
    model: 'stub',
    openAiCompatible: true,
    validationAttempts: 2,
    retry: (fn) => callWithRetry(ctx(), fn),
  }
  return { context, prompts, calls, nativeCalls, structuredCalls: () => structuredCalls }
}

const human = new HumanMessage('write items')

async function structuredChecks() {
  // Native path answers cleanly.
  let s = stubContext({ structured: () => ({ raw: new AIMessage(''), parsed: { items: ['a'] } }) })
  assert.deepEqual(await generateNativeStructured(s.context, [human], schema, { accept }), { items: ['a'] })

  // Parsed null but the answer is sitting in the raw text behind a fence: salvaged for free (no repair call).
  s = stubContext({ structured: () => ({ raw: new AIMessage('Here you go:\n```json\n{"items":["b"]}\n```'), parsed: null }) })
  assert.deepEqual(await generateNativeStructured(s.context, [human], schema, { accept }), { items: ['b'] })
  assert.equal(s.prompts.length, 0)

  // Garbage raw text: one repair call (text only, schema restated), whose answer is used.
  s = stubContext({
    structured: () => ({ raw: new AIMessage('sorry, no'), parsed: null }),
    plain: () => '{"items":["fixed"]}',
  })
  assert.deepEqual(await generateNativeStructured(s.context, [human], schema, { accept }), { items: ['fixed'] })
  assert.equal(s.prompts.length, 1)
  assert.ok(s.prompts[0].includes('JSON schema') && s.prompts[0].includes('sorry, no'))

  // An EMPTY but schema-valid answer is not success when the caller says it is not usable: it is told so, and
  // after the validation budget the stage fails with the zod error that triggers the schema-in-prompt fallback.
  s = stubContext({
    structured: () => ({ raw: new AIMessage('{"items":[]}'), parsed: { items: [] } }),
    plain: () => '{"items":[]}',
  })
  await assert.rejects(generateNativeStructured(s.context, [human], schema, { accept }), (e) => isSchemaIgnored(e))
  assert.equal(s.structuredCalls(), 2, 'the validation budget, not the transport budget')
  assert.ok(
    s.prompts.every((p) => p.includes('contained no entries')),
    'the repair names the real problem',
  )

  // Schema-in-prompt: the shape is rendered into the prompt, prose around the JSON is tolerated.
  s = stubContext({ plain: () => 'Sure! {"items":["x","y"]} hope that helps' })
  assert.deepEqual(await generateSchemaInPrompt(s.context, [human], schema, { accept }), { items: ['x', 'y'] })
  assert.ok(s.prompts[0].includes('OUTPUT SHAPE') && s.prompts[0].includes('"items"'))

  // Which failures earn the fallback: a refused mechanism or an ignored schema, never a transport problem.
  assert.ok(isSchemaUnsupported(new Error('400 response_format json_schema is not supported by this model')))
  assert.ok(isSchemaUnsupported(new Error('Tool use is unsupported')))
  assert.ok(!isSchemaUnsupported(new Error('429 rate limit, tool call')), 'a 429 is never "unsupported"')
  assert.ok(!isSchemaUnsupported(new Error('request timeout')))
  assert.ok(isSchemaIgnored(new Error('zod validation error: x')))
  assert.ok(!isSchemaIgnored(new Error('socket hang up')))

  // Thinking blocks are dropped from the text; plain strings and nulls are handled.
  assert.equal(messageContentToText([{ type: 'thinking', text: 'hmm' }, { type: 'text', text: 'A' }, 'B']), 'AB')
  assert.equal(messageContentToText(null), '')
  assert.equal(messageContentToText('x'), 'x')

  // Plan 33 P2: an optional system message. Without one the provider gets exactly the one HumanMessage it always did.
  const kinds = (msgs: BaseMessage[]) => msgs.map((m) => m.getType())
  s = stubContext({ plain: () => 'ok' })
  assert.equal(await generateText(s.context, 'the prompt'), 'ok')
  assert.deepEqual(kinds(s.calls[0]), ['human'])
  assert.equal(s.calls[0][0].content, 'the prompt')

  // With one: [System, Human], in that order, the system text untouched.
  assert.equal(await generateText(s.context, 'the prompt', 'the rules'), 'ok')
  assert.deepEqual(kinds(s.calls[1]), ['system', 'human'])
  assert.equal(s.calls[1][0].content, 'the rules')
  assert.equal(s.calls[1][1].content, 'the prompt')

  // Multimodal parts ride in the human message; the system stays text.
  const parts = [
    { type: 'text', text: 'panel 1' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } },
  ]
  await generateText(s.context, parts as never, 'the rules')
  assert.deepEqual(kinds(s.calls[2]), ['system', 'human'])
  assert.deepEqual(s.calls[2][1].content, parts)

  // Schema-in-prompt with a system message: OUTPUT SHAPE goes on the human message, never the system one.
  s = stubContext({ plain: () => '{"items":["x"]}' })
  const sys = new SystemMessage('the rules')
  assert.deepEqual(await generateSchemaInPrompt(s.context, [sys, human], schema, { accept }), { items: ['x'] })
  assert.deepEqual(kinds(s.calls[0]), ['system', 'human'])
  assert.equal(s.calls[0][0].content, 'the rules')
  const shaped = s.calls[0][1].content as string
  assert.ok(shaped.startsWith('write items') && shaped.includes('OUTPUT SHAPE'))

  // Native path hands the whole list to the model; its repair call stays a lone human message (its own output only).
  s = stubContext({ structured: () => ({ raw: new AIMessage('sorry, no'), parsed: null }), plain: () => '{"items":["fixed"]}' })
  assert.deepEqual(await generateNativeStructured(s.context, [sys, human], schema, { accept }), { items: ['fixed'] })
  assert.deepEqual(kinds(s.nativeCalls[0]), ['system', 'human'])
  assert.deepEqual(kinds(s.calls[0]), ['human'], 'the repair call never carries the system message')
}

async function agentChecks() {
  // The agent path: `system` is its own field on the request, the parts are untouched, and the MCP content shows it
  // first as one marked block. (LLMService imports electron, so only ask()'s one-line pass-through is not run here.)
  const q = createAgentQueue()
  const parts = [{ type: 'text' as const, text: 'panel facts' }]
  const base = {
    label: 'narrate',
    slot: 'narrate',
    output: { kind: 'text' as const },
    parts,
    attempts: 1,
    validate: (raw: unknown) => ({ ok: true as const, value: raw }),
  }
  const answered = q.enqueue({ ...base, system: 'the rules' })
  const got = await q.next()
  assert.equal(got?.request.system, 'the rules')
  assert.deepEqual(got?.parts, parts)
  q.submit(got!.request.id, 'x')
  await answered

  void q.enqueue(base)
  const plain = await q.next()
  assert.equal(plain?.request.system, undefined, 'no system, no field')

  assert.deepEqual(toMcpContent(parts), [{ type: 'text', text: 'panel facts' }], 'without system: unchanged')
  const blocks = toMcpContent(parts, 'the rules')
  assert.equal(blocks.length, 2)
  assert.ok(blocks[0].type === 'text' && blocks[0].text.startsWith('SYSTEM (rules for this request):\nthe rules'))
  assert.deepEqual(blocks[1], { type: 'text', text: 'panel facts' })
}

retryChecks()
  .then(structuredChecks)
  .then(agentChecks)
  .then(() => console.log('llmRetry.check.ts: all assertions passed'))
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
