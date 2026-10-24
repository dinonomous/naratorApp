// Plan 23: model calls answered by an agent harness over MCP. Pins the queue (lease, reject-then-fix, lease
// expiry, idle timeout, hold, Stop), that only work inside the agent scope reaches it, and the MCP error and
// content mapping. What a regression here costs: a run that hangs forever on a closed chat, a bad answer
// written as narration, or vision images arriving out of order.
import assert from 'node:assert/strict'
import { z } from 'zod'
import { CancelledError } from '../../main/shared/cancel'
import { checkJson, checkText, createAgentQueue, currentAgent, withAgentScope } from '../../main/shared/llm/agentQueue'
import { toMcpContent } from '../../main/mcp/content'
import { McpToolError, toToolError } from '../../main/mcp/errors'

async function main() {
  let clock = 1_000_000
  const now = () => clock
  const q = createAgentQueue({ now, idleMs: 5 * 60_000, leaseMs: 10 * 60_000 })
  const Tag = z.object({ chunks: z.array(z.object({ panel_id: z.number(), from: z.number() })) })
  const nonEmpty = (v: z.infer<typeof Tag>) => v.chunks.length > 0

  // Scope: set inside, gone outside, kept across awaits.
  assert.equal(currentAgent(), undefined)
  await withAgentScope({ harness: 'claude-code' }, async () => {
    await Promise.resolve()
    assert.deepEqual(currentAgent(), { harness: 'claude-code' })
  })
  assert.equal(currentAgent(), undefined)

  // A structured call: wrong shape → rejected with the reason, empty → rejected by accept, fixed → resolves.
  q.touch()
  const pending = q.enqueue({
    label: 'tag',
    slot: 'general',
    scope: { seriesSlug: 's', chapterNumber: 3, stage: 'narration' },
    output: { kind: 'json', schema: {} },
    parts: [{ type: 'text', text: 'segments…' }],
    validate: (raw) => checkJson(Tag, raw, nonEmpty),
    attempts: 3,
  })
  assert.equal(await q.lease(['narrate'], 0), null, 'labels filter')
  const got = await q.lease(undefined, 0)
  assert.ok(got)
  assert.equal(got.request.label, 'tag')
  assert.equal(got.request.attempt, 1)
  assert.equal(await q.lease(undefined, 0), null, 'a leased request is not handed out twice')

  const bad = q.submit(got.request.id, { chunks: [{ panel_id: 'x' }] })
  assert.equal(bad.accepted, false)
  assert.ok(!bad.accepted && bad.attemptsLeft === 2 && /panel_id/.test(bad.errors[0]))
  const empty = q.submit(got.request.id, '{"chunks": []}')
  assert.ok(!empty.accepted && empty.attemptsLeft === 1 && /own check/.test(empty.errors[0]))
  assert.deepEqual(q.submit(got.request.id, '```json\n{"chunks":[{"panel_id":4,"from":0}]}\n```', 'opus'), { accepted: true })
  assert.deepEqual(await pending, { value: { chunks: [{ panel_id: 4, from: 0 }] }, model: 'opus' })
  assert.throws(() => q.submit(got.request.id, 'late'), /No pending request/)

  // Out of attempts: the awaiting call fails like a model that never matched its schema.
  const doomed = q.enqueue({ label: 'narrate', slot: 'narrate', output: { kind: 'text' }, parts: [], validate: checkText, attempts: 1 })
  const doomedReq = (await q.lease(undefined, 0))!
  const last = q.submit(doomedReq.request.id, { not: 'text' })
  assert.ok(!last.accepted && last.attemptsLeft === 0 && /plain text/.test(last.errors[0]))
  await assert.rejects(doomed, /never matched/)

  // fail_request: the call fails with the harness's reason.
  const declined = q.enqueue({ label: 'vision', slot: 'vision', output: { kind: 'text' }, parts: [], validate: checkText, attempts: 2 })
  q.fail((await q.lease(undefined, 0))!.request.id, 'usage limit reached')
  await assert.rejects(declined, /declined vision: usage limit reached/)

  // Long poll: a waiting lease wakes when a request arrives.
  const waiting = q.lease(undefined, 2_000)
  const arrived = q.enqueue({ label: 'summary', slot: 'general', output: { kind: 'text' }, parts: [], validate: checkText, attempts: 1 })
  const woke = await waiting
  assert.equal(woke?.request.label, 'summary')
  q.submit(woke!.request.id, 'A summary.')
  assert.deepEqual(await arrived, { value: 'A summary.', model: undefined })

  // Lease expiry: back on the queue, and the idle clock restarts from then rather than failing it at once.
  const slow = q.enqueue({ label: 'vision', slot: 'vision', output: { kind: 'text' }, parts: [], validate: checkText, attempts: 1 })
  const slowReq = (await q.lease(undefined, 0))!
  clock += 9 * 60_000
  q.sweep()
  assert.equal(await q.lease(undefined, 0), null, 'still leased at 9 min')
  clock += 2 * 60_000
  q.sweep()
  const retaken = await q.lease(undefined, 0)
  assert.equal(retaken?.request.id, slowReq.request.id, 'lease ran out → taken again')
  q.submit(retaken!.request.id, 'ok')
  await slow

  // Idle timeout: untaken for 5 minutes with no contact → fails. hold() and touch() both stop that.
  q.touch()
  const idle = q.enqueue({ label: 'narrate', slot: 'narrate', output: { kind: 'text' }, parts: [], validate: checkText, attempts: 1 })
  clock += 4 * 60_000
  q.touch() // any tool call from the harness counts as contact
  clock += 4 * 60_000
  q.sweep()
  assert.equal(q.list().length, 1, 'contact 4 min ago: still waiting')
  q.hold(30)
  clock += 20 * 60_000
  q.sweep()
  assert.equal(q.list().length, 1, 'held')
  clock += 11 * 60_000
  q.sweep()
  await assert.rejects(idle, /stopped answering/)
  assert.equal(q.list().length, 0)

  // Stop: the pipeline's signal rejects the waiting call with CancelledError, and its id is gone.
  const controller = new AbortController()
  const stopped = q.enqueue({
    label: 'vision',
    slot: 'vision',
    output: { kind: 'text' },
    parts: [],
    validate: checkText,
    attempts: 1,
    signal: controller.signal,
  })
  const stoppedReq = (await q.lease(undefined, 0))!
  controller.abort(new CancelledError())
  await assert.rejects(stopped, CancelledError)
  assert.throws(() => q.submit(stoppedReq.request.id, 'too late'), /No pending request/)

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
