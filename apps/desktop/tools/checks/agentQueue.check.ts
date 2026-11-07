// Plans 23 + 30: model calls answered by an agent harness over MCP. Pins the queue (oldest first, the same request
// until answered, reject-then-fix, no timeout, Stop), that only work inside the agent scope reaches it, and the MCP
// error and content mapping. What a regression here costs: a harness that cannot get back a request it lost (the
// 2026-11-01 Codex stall), a bad answer written as narration, or vision images arriving out of order.
import assert from 'node:assert/strict'
import { z } from 'zod'
import { CancelledError } from '../../main/shared/cancel'
import { checkJson, checkText, createAgentQueue, currentAgent, withAgentScope } from '../../main/shared/llm/agentQueue'
import { toMcpContent } from '../../main/mcp/content'
import { McpToolError, toToolError } from '../../main/mcp/errors'

async function main() {
  let clock = 1_000_000
  const now = () => clock
  const q = createAgentQueue({ now })
  const Tag = z.object({ chunks: z.array(z.object({ panel_id: z.number(), from: z.number() })) })
  const nonEmpty = (v: z.infer<typeof Tag>) => v.chunks.length > 0
  const text = (label: string, extra: { attempts?: number; signal?: AbortSignal } = {}) =>
    q.enqueue({
      label,
      slot: 'general',
      output: { kind: 'text' },
      parts: [],
      validate: checkText,
      attempts: extra.attempts ?? 1,
      signal: extra.signal,
    })

  // Scope: set inside, gone outside, kept across awaits.
  assert.equal(currentAgent(), undefined)
  await withAgentScope({ harness: 'claude-code' }, async () => {
    await Promise.resolve()
    assert.deepEqual(currentAgent(), { harness: 'claude-code' })
  })
  assert.equal(currentAgent(), undefined)

  // A structured call: wrong shape → rejected with the reason, empty → rejected by accept, fixed → resolves.
  const pending = q.enqueue({
    label: 'tag',
    slot: 'general',
    scope: { seriesSlug: 's', chapterNumber: 3, stage: 'narration' },
    output: { kind: 'json', schema: {} },
    parts: [{ type: 'text', text: 'segments…' }],
    validate: (raw) => checkJson(Tag, raw, nonEmpty),
    attempts: 3,
  })
  assert.equal(await q.next(['narrate'], 0), null, 'labels filter')
  assert.equal(await q.next(undefined, 0, { seriesSlug: 's', chapterNumber: 4 }), null, 'another chapter’s filter skips it')
  const got = await q.next(undefined, 0, { seriesSlug: 's', chapterNumber: 3 })
  assert.ok(got)
  assert.equal(got.request.label, 'tag')
  assert.equal(got.request.attempt, 1)
  // The 2026-11-01 stall: Codex lost the request it was handed and asking again returned nothing.
  assert.equal((await q.next(undefined, 0))?.request.id, got.request.id, 'asking again hands back the same request')

  const bad = q.submit(got.request.id, { chunks: [{ panel_id: 'x' }] })
  assert.equal(bad.accepted, false)
  assert.ok(!bad.accepted && bad.attemptsLeft === 2 && /panel_id/.test(bad.errors[0]))
  assert.equal((await q.next(undefined, 0))?.request.attempt, 2, 'a rejected request is still the one waiting, next attempt')
  const empty = q.submit(got.request.id, '{"chunks": []}')
  assert.ok(!empty.accepted && empty.attemptsLeft === 1 && /own check/.test(empty.errors[0]))
  assert.deepEqual(q.submit(got.request.id, '```json\n{"chunks":[{"panel_id":4,"from":0}]}\n```', 'opus'), { accepted: true })
  assert.deepEqual(await pending, { value: { chunks: [{ panel_id: 4, from: 0 }] }, model: 'opus' })
  assert.throws(() => q.submit(got.request.id, 'late'), /already answered.*next_request/, 'a second answer is told where to go')

  // Out of attempts: the awaiting call fails like a model that never matched its schema.
  const doomed = text('narrate')
  const doomedReq = (await q.next(undefined, 0))!
  const last = q.submit(doomedReq.request.id, { not: 'text' })
  assert.ok(!last.accepted && last.attemptsLeft === 0 && /plain text/.test(last.errors[0]))
  await assert.rejects(doomed, /never matched/)

  // fail_request: the call fails with the harness's reason.
  const declined = text('vision', { attempts: 2 })
  q.fail((await q.next(undefined, 0))!.request.id, 'usage limit reached')
  await assert.rejects(declined, /declined vision: usage limit reached/)

  // Long poll: a waiting next() wakes when a request arrives.
  const waiting = q.next(undefined, 2_000)
  const arrived = text('summary')
  const woke = await waiting
  assert.equal(woke?.request.label, 'summary')
  q.submit(woke!.request.id, 'A summary.')
  assert.deepEqual(await arrived, { value: 'A summary.', model: undefined })

  // Nothing times out: a request nobody answers for hours is still waiting, and says how long.
  const patient = text('narrate')
  clock += 3 * 60 * 60_000
  assert.deepEqual(
    q.list().map((r) => [r.label, r.waitingSeconds]),
    [['narrate', 3 * 60 * 60]],
  )
  q.submit((await q.next(undefined, 0))!.request.id, 'still here')
  await patient

  // Stop: the pipeline's signal rejects the waiting call with CancelledError, and its id is gone.
  const controller = new AbortController()
  const stopped = text('vision', { signal: controller.signal })
  const stoppedReq = (await q.next(undefined, 0))!
  controller.abort(new CancelledError())
  await assert.rejects(stopped, CancelledError)
  assert.throws(() => q.submit(stoppedReq.request.id, 'too late'), /No pending request/)
  assert.equal(q.list().length, 0)

  // Oldest first (vision fans out 4 batches at once; they come back in the order asked).
  const first = text('tag')
  const second = text('narrate')
  assert.equal((await q.next(undefined, 0))!.request.label, 'tag')
  assert.equal((await q.next(undefined, 0))!.request.label, 'tag', 'still the oldest until it is answered')
  q.submit((await q.next(undefined, 0))!.request.id, 'tagged')
  await first
  const secondReq = (await q.next(undefined, 0))!
  assert.equal(secondReq.request.label, 'narrate')
  q.submit(secondReq.request.id, 'narrated')
  await second

  // Server switched off: everything waiting fails.
  const orphan = q.enqueue({ label: 'outro', slot: 'general', output: { kind: 'text' }, parts: [], validate: checkText, attempts: 1 })
  q.rejectAll('switched off')
  await assert.rejects(orphan, /switched off/)

  // Content: order kept, data URLs become image blocks.
  assert.deepEqual(
    toMcpContent([
      { type: 'text', text: '--- Panel 1 ---' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } },
      { type: 'text', text: '--- Panel 2 ---' },
      { type: 'image_url', image_url: { url: 'http://x/y.png' } },
    ]),
    [
      { type: 'text', text: '--- Panel 1 ---' },
      { type: 'image', mimeType: 'image/jpeg', data: 'QUJD' },
      { type: 'text', text: '--- Panel 2 ---' },
      { type: 'text', text: '[image not inlined: http://x/y.png]' },
    ],
  )

  // Errors: one envelope for every failure.
  assert.deepEqual(toToolError(new McpToolError('BUSY', 'running', { runId: 'r' })), {
    code: 'BUSY',
    message: 'running',
    details: { runId: 'r' },
  })
  assert.deepEqual(toToolError(Object.assign(new Error('No such chapter'), { code: 'NOT_FOUND' })), {
    code: 'NOT_FOUND',
    message: 'No such chapter',
  })
  assert.equal(toToolError(Object.assign(new Error('already running'), { code: 'CONFLICT' })).code, 'BUSY')
  assert.equal(toToolError(new CancelledError()).code, 'CANCELLED')
  const zodErr = z.object({ a: z.number() }).safeParse({ a: 'x' }).error
  assert.deepEqual(toToolError(zodErr), {
    code: 'BAD_INPUT',
    message: 'Invalid input',
    details: { issues: [`a: ${zodErr!.issues[0].message}`] },
  })
  assert.deepEqual(toToolError(new Error('boom')), { code: 'INTERNAL', message: 'boom' })

  console.log('agentQueue.check: ok')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
