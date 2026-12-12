// Plan 37 J4 + J5: what a job does with a request no agent answers (which to notify, which to answer with the API
// model: whole-server silence, never per request), the queue's fallback seam and its "already answered" path, and
// the model-free chapter flags. A wrong decision here either bills the user's key while an agent is still working,
// or never answers at all.
import assert from 'node:assert/strict'
import { z } from 'zod'
import { checkJson, checkText, createAgentQueue } from '../../main/shared/llm/agentQueue'
import { DEFAULT_FALLBACK_MINUTES, fallbackDecisions, parseFallbackPolicy, type FallbackPolicy } from '../../main/pipeline/fallbackPolicy'
import { chapterFlags, reviewCount } from '../../main/pipeline/jobReport'

const MIN = 60_000
const pol = (modelFallback: FallbackPolicy['modelFallback'], fallbackMinutes = 15): FallbackPolicy => ({ modelFallback, fallbackMinutes })

assert.deepEqual(parseFallbackPolicy({}), pol('wait', DEFAULT_FALLBACK_MINUTES))
assert.deepEqual(parseFallbackPolicy({ modelFallback: 'api', fallbackMinutes: 5 }), pol('api', 5))
assert.deepEqual(
  parseFallbackPolicy({ modelFallback: 'sudo', fallbackMinutes: -1 }),
  pol('wait', DEFAULT_FALLBACK_MINUTES),
  'junk = safe default',
)

const none = new Set<string>()
const decide = (silentMs: number, waiting: Parameters<typeof fallbackDecisions>[1], notified = none) =>
  fallbackDecisions(silentMs, waiting, notified)
// wait: never anything
assert.deepEqual(decide(99 * MIN, [{ id: 'a', waitedMs: 99 * MIN, policy: pol('wait') }]), { notify: [], answer: [] })
// not a job's request: never touched
assert.deepEqual(decide(99 * MIN, [{ id: 'a', waitedMs: 99 * MIN, policy: null }]), { notify: [], answer: [] })
// notify: past the limit, once
assert.deepEqual(
  decide(0, [{ id: 'a', waitedMs: 16 * MIN, policy: pol('notify') }]),
  { notify: ['a'], answer: [] },
  'notify even while agents are active',
)
assert.deepEqual(decide(0, [{ id: 'a', waitedMs: 14 * MIN, policy: pol('notify') }]), { notify: [], answer: [] })
assert.deepEqual(
  decide(0, [{ id: 'a', waitedMs: 16 * MIN, policy: pol('notify') }], new Set(['a'])),
  { notify: [], answer: [] },
  'once per request',
)
// api: needs the request AND the whole server quiet past the limit
assert.deepEqual(decide(16 * MIN, [{ id: 'a', waitedMs: 20 * MIN, policy: pol('api') }]), { notify: [], answer: ['a'] })
assert.deepEqual(
  decide(2 * MIN, [{ id: 'a', waitedMs: 20 * MIN, policy: pol('api') }]),
  { notify: [], answer: [] },
  'another worker called 2 min ago: nobody is pre-empted',
)
assert.deepEqual(
  decide(30 * MIN, [{ id: 'a', waitedMs: 3 * MIN, policy: pol('api') }]),
  { notify: [], answer: [] },
  'a fresh request has not waited yet',
)
assert.deepEqual(
  decide(11 * MIN, [{ id: 'a', waitedMs: 11 * MIN, policy: pol('api', 10) }]),
  { notify: [], answer: ['a'] },
  'custom minutes',
)

async function main() {
  let clock = 0
  const q = createAgentQueue({ now: () => clock })
  assert.equal(q.lastActivityAt(), 0)
  const Out = z.object({ n: z.number() })
  const asked = (fallback?: () => Promise<{ value: unknown; model?: string }>) =>
    q.enqueue({
      label: 'narrate',
      slot: 'narrate',
      output: { kind: 'json', schema: {} },
      parts: [],
      validate: (raw) => checkJson(Out, raw),
      attempts: 1,
      fallback,
    })

  // a caller asking, even while waiting, counts as activity
  clock = 5 * MIN
  const nobody = await q.next(undefined, 0)
  assert.equal(nobody, null)
  assert.equal(q.lastActivityAt(), 5 * MIN)

  // the fallback answers once, through the same validate; the agent's late answer is told, not errored
  let calls = 0
  const p = asked(async () => (calls++, { value: { n: 7 }, model: 'api-model' }))
  const id = q.list()[0].id
  assert.equal(await q.answerByFallback(id), true)
  assert.deepEqual(await p, { value: { n: 7 }, model: 'api-model', viaApi: true })
  assert.equal(q.list().length, 0)
  assert.deepEqual(q.submit(id, { n: 1 }), { accepted: false, errors: [], attemptsLeft: 0, alreadyAnswered: true })
  assert.equal(await q.answerByFallback(id), false)
  assert.equal(calls, 1)
  assert.throws(() => q.submit('never-existed', 'x'), /No pending request/, 'an unknown id is still NOT_FOUND')

  // an answer that fails the request's own check is not used: the request keeps waiting for an agent, and is not retried
  void asked(async () => ({ value: { wrong: true } }))
  const id2 = q.list()[0].id
  await assert.rejects(q.answerByFallback(id2), /failed narrate/)
  assert.equal(q.list().length, 1)
  assert.equal(await q.answerByFallback(id2), false, 'one try per request')

  // a request with no fallback (not from an LLMService) is left alone
  void q.enqueue({ label: 'x', slot: 'general', output: { kind: 'text' }, parts: [], validate: checkText, attempts: 1 })
  assert.equal(await q.answerByFallback(q.list()[1].id), false)

  // an agent answers while the API call is out: first wins, the fallback result is dropped
  let release!: () => void
  const slow = asked(() => new Promise((r) => (release = () => r({ value: { n: 1 } }))))
  const id3 = q
    .list()
    .map((r) => r.id)
    .filter((i) => i !== id2 && i !== q.list()[1].id)[0]
  const racing = q.answerByFallback(id3)
  assert.deepEqual(q.submit(id3, { n: 9 }), { accepted: true })
  release()
  assert.equal(await racing, false)
  assert.deepEqual(((await slow) as { value: unknown }).value, { n: 9 })

  // J5
  assert.deepEqual(chapterFlags({ hasVideo: true, clips: [{ panelIndex: 1, hasAudio: true, text: 'He ran.' }] }), [])
  assert.deepEqual(
    chapterFlags({
      hasVideo: false,
      clips: [
        { panelIndex: 2, hasAudio: false, text: 'a' },
        { panelIndex: 5, hasAudio: false, text: '#3 spoke' },
        { panelIndex: 6, hasAudio: true, text: 'Room #12 is fine' },
      ],
    }),
    ['no chapter video', 'no audio for panels 2, 5', 'a #N face label is left in the narration of panels 5, 6'],
  )
  assert.equal(
    reviewCount([
      { inReview: true, pastReview: false },
      { inReview: false, pastReview: true },
      { inReview: false, pastReview: false },
    ]),
    2,
  )
  console.log('fallbackPolicy.check ok')
}
void main()
