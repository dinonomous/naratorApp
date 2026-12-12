// Plans 23 + 30: model calls answered by an agent harness over MCP. Pins the queue (oldest first, the same request
// until answered, reject-then-fix, no timeout, Stop), that only work inside the agent scope reaches it, and the MCP
// error and content mapping. What a regression here costs: a harness that cannot get back a request it lost (the
// 2026-11-01 Codex stall), a bad answer written as narration, or vision images arriving out of order.
import assert from 'node:assert/strict'
import { z } from 'zod'
import { CancelledError } from '../../main/shared/cancel'
import { CLAIM_STALE_MS, checkJson, checkText, createAgentQueue, currentAgent, withAgentScope } from '../../main/shared/llm/agentQueue'
import { toMcpContent } from '../../main/mcp/content'
import { McpToolError, toToolError } from '../../main/mcp/errors'
import { workAhead } from '../../main/mcp/workAhead'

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

  // Worker claims: parallel vision workers each get their own batch; no worker id keeps the oldest-first rule.
  const v1 = text('vision')
  const v2 = text('vision')
  const a = (await q.next(['vision'], 0, undefined, 'w1'))!
  const b = (await q.next(['vision'], 0, undefined, 'w2'))!
  assert.notEqual(a.request.id, b.request.id, 'two workers get different requests')
  assert.equal((await q.next(['vision'], 0, undefined, 'w1'))!.request.id, a.request.id, 'a worker gets its own claim back')
  assert.equal(await q.next(['vision'], 0, undefined, 'w3'), null, 'a third worker finds both held')
  assert.equal((await q.next(['vision'], 0))!.request.id, a.request.id, 'no worker id: the oldest, claims ignored')
  assert.deepEqual(
    q.list().map((r) => r.worker),
    ['w1', 'w2'],
    'list_requests shows who holds each',
  )
  clock += CLAIM_STALE_MS
  assert.equal((await q.next(['vision'], 0, undefined, 'w3'))!.request.id, a.request.id, 'a stale claim is takeable by anyone')
  assert.equal((await q.next(['vision'], 0, undefined, 'w1'))!.request.id, b.request.id, 'w1 lost it to w3, takes the stale other')
  q.submit(a.request.id, 'a')
  q.submit(b.request.id, 'b')
  await Promise.all([v1, v2])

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

  // A caller that takes only some kinds (a vision subagent) is never handed another kind, even an older one, and
  // hears "done" once its chapter is past those kinds, not after waiting out narration (2026-11-12: a vision-only
  // Haiku run was handed and answered a narrate batch).
  const olderNarrate = text('narrate')
  const newerVision = text('vision')
  const visionOnly = (await q.next(['vision'], 0))!
  assert.equal(visionOnly.request.label, 'vision', 'labels skip an older request of another kind')
  q.submit(visionOnly.request.id, 'v')
  q.submit((await q.next(undefined, 0))!.request.id, 'n')
  assert.deepEqual(await Promise.all([olderNarrate, newerVision]), [
    { value: 'n', model: undefined },
    { value: 'v', model: undefined },
  ])

  const ch = { seriesSlug: 's', chapterNumber: 7 }
  const ahead = (labels: string[] | undefined, lastStage: string | undefined, waiting: string[] = []) =>
    workAhead({
      waiting: waiting.map((label) => ({ label, scope: ch })),
      runs: [{ ...ch, lastStage }],
      runningTasks: 0,
      chapter: ch,
      labels,
    })
  const narration = ['narrate', 'tag', 'castResolve', 'summary']
  assert.equal(ahead(['vision'], 'castId'), true, 'vision still to come')
  assert.equal(ahead(['vision'], 'vision'), true)
  assert.equal(ahead(['vision'], 'narration'), false, 'past vision: done for a vision-only caller')
  assert.equal(ahead(undefined, 'narration'), true, 'an unfiltered caller still waits for narration')
  assert.equal(ahead(narration, 'vision'), true, 'narration kinds wait through vision')
  assert.equal(ahead(narration, 'tts'), false)
  assert.equal(ahead(['vision'], 'narration', ['vision']), true, 'a vision request still waiting (tail retry) counts')
  assert.equal(ahead(['vision'], 'narration', ['narrate']), false, 'a waiting request of another kind does not')
  assert.equal(ahead(['intro'], 'narration'), true, 'an unknown kind waits through every model stage, as before')
  assert.equal(ahead(['intro'], 'tts'), false)
  assert.equal(ahead(['vision'], undefined), true, 'a run that has not reported a stage yet')
  assert.equal(
    workAhead({ waiting: [], runs: [{ ...ch, chapterNumber: 8 }], runningTasks: 0, chapter: ch, labels: ['vision'] }),
    false,
    "another chapter's run is not this caller's work",
  )

  // Plan 37 X0: the check kinds. A chunk run asks panelCheck/chapterKind; castId asks faceCheck/frameCheck.
  for (const [label, asks, past] of [
    ['panelCheck', 'chunk', 'castId'],
    ['chapterKind', 'chunk', 'castId'],
    ['faceCheck', 'castId', 'vision'],
    ['frameCheck', 'castId', 'vision'],
  ]) {
    assert.equal(ahead([label], asks), true, `${label} can still come while ${asks} runs`)
    assert.equal(ahead([label], past), false, `${label}: done once past ${asks}`)
    assert.equal(ahead([label], past, [label]), true, `${label}: a waiting request still counts`)
  }
  assert.equal(ahead(['faceCheck'], 'chunk'), true, 'faceCheck waits through chunk')
  assert.equal(ahead(['vision'], 'chunk'), true, 'a chunk run is ahead of vision')
  // A running series job's chapter (no stage reported) is not "done" for a chapter-scoped worker, and only for that chapter.
  const job = { ...ch }
  const jobAhead = (labels: string[], chapter = ch) => workAhead({ waiting: [], runs: [job], runningTasks: 0, chapter, labels })
  assert.equal(jobAhead(['chapterKind']), true, 'between chunk and castId the job still owes chapterKind')
  assert.equal(jobAhead(['chapterKind'], { ...ch, chapterNumber: 9 }), false, "another chapter's worker is not held")

  console.log('agentQueue.check: ok')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
