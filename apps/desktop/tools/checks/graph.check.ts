import assert from 'node:assert/strict'
import { createNarrationPhases, type TagInput } from '../../main/features/narration/generation/phases'
import { splitIntoSegments, joinSegments } from '../../main/features/narration/prompts/narration'
import { narrationBatches } from '../../main/features/narration/generation/batches'

const draft = 'The door opens. The guard falls.'
const input: TagInput = { narratedText: draft, expectedIds: [1, 2], panelFacts: [{ panelId: 1 }, { panelId: 2 }] }
const tag = (panel_id: number, from: number, to: number) => ({ panel_id, from, to, emotion: 'neutral', intensity: 0.5 })
const valid = [tag(1, 1, 1), tag(2, 2, 2)]
const quiet = { log() {} }
function model(chunks: unknown[] = valid) {
  return { generate: async () => draft, generateParsed: async <T>() => ({ chunks }) as T }
}

async function main() {
  const phases = createNarrationPhases({ narrate: model(), tag: model() }, new AbortController().signal, quiet)
  assert.equal(await phases.narrate({ prompt: 'p' }), draft)
  const result = await phases.tag(input)
  assert.deepEqual(
    result.chunks.map((c) => c.narration),
    ['The door opens.', 'The guard falls.'],
  )
  assert.equal(result.chunks.map((c) => c.narration).join(' '), draft, 'every segment survives exactly once')

  for (const chunks of [
    [tag(1, 0, 0), tag(2, 0, 0)],
    [tag(99, 1, 2)],
    [tag(1, 1, 1), tag(1, 2, 2)],
    [tag(1, 1, 1.5), tag(2, 2, 2)],
    [tag(1, 1, 1), tag(2, 1, 2)],
    [tag(1, 2, 2), tag(2, 0, 0)],
    [tag(1, 1, 1), tag(2, 2, 99)],
    [tag(1, 1, 2)],
    [tag(1, 2, 1), tag(2, 2, 2)],
    [{ ...tag(1, 1, 1), intensity: 1.01 }, tag(2, 2, 2)],
  ]) {
    const invalid = createNarrationPhases({ narrate: model(), tag: model(chunks) }, new AbortController().signal, quiet)
    await assert.rejects(invalid.tag(input), /./, JSON.stringify(chunks))
  }
  const prompts: string[] = []
  const answers = [[tag(1, 1, 1), tag(2, 1, 2)], valid]
  const corrected = createNarrationPhases(
    {
      narrate: model(),
      tag: {
        ...model(),
        generateParsed: async <T>(prompt: string) => {
          prompts.push(prompt)
          return { chunks: answers.shift() } as T
        },
      },
    },
    new AbortController().signal,
    quiet,
  )
  assert.equal((await corrected.tag(input)).chunks.length, 2, 'a bad attribution gets one corrected retry')
  assert.equal(prompts.length, 2)
  assert.match(prompts[1], /rejected: Invalid attribution for panel 2/, 'the retry says what was wrong')
  const cut = createNarrationPhases({ narrate: model(), tag: model([tag(1, 1, 2), tag(2, 0, 0)]) }, new AbortController().signal, quiet)
  assert.equal((await cut.tag(input)).chunks.length, 1, 'explicit cuts are valid when all prose is assigned elsewhere')
  const empty = createNarrationPhases(
    { narrate: { ...model(), generate: async () => '' }, tag: model() },
    new AbortController().signal,
    quiet,
  )
  await assert.rejects(empty.narrate({ prompt: 'p' }), /no prose/)
  await assert.rejects(empty.tag({ ...input, narratedText: '' }), /empty narration/)
  const failed = createNarrationPhases(
    {
      narrate: model(),
      tag: {
        ...model(),
        generateParsed: async () => {
          throw new Error('quota')
        },
      },
    },
    new AbortController().signal,
    quiet,
  )
  await assert.rejects(failed.tag(input), /quota/, 'logging is not an error channel')

  // Attribution remains in flight while an independent prose call completes.
  let finish!: () => void
  const hold = new Promise<void>((resolve) => {
    finish = resolve
  })
  const calls: string[] = []
  const concurrent = createNarrationPhases(
    {
      narrate: {
        ...model(),
        generate: async (_prompt, options) => {
          calls.push('narrate')
          assert.equal(options?.system, 'contract')
          return 'Next batch.'
        },
      },
      tag: {
        ...model(),
        generateParsed: async <T>(prompt: string, _schema: unknown, options?: { system?: string }) => {
          assert.ok(prompt.includes('The door opens.'))
          assert.ok(options?.system?.includes('SEGMENTS'))
          await hold
          calls.push('tag')
          return { chunks: valid } as T
        },
      },
    },
    new AbortController().signal,
    quiet,
  )
  const pending = concurrent.tag(input)
  assert.equal(await concurrent.narrate({ prompt: 'next', system: 'contract' }), 'Next batch.')
  finish()
  assert.equal((await pending).chunks.map((c) => c.narration).join(' '), draft)
  assert.deepEqual(calls, ['narrate', 'tag'])

  const controller = new AbortController()
  controller.abort(new Error('cancelled'))
  const cancelled = createNarrationPhases({ narrate: model(), tag: model() }, controller.signal, quiet)
  await assert.rejects(cancelled.narrate({ prompt: 'p' }), /cancelled/)
  await assert.rejects(cancelled.tag(input), /cancelled/)

  const facts = Array.from({ length: 50 }, (_, i) => ({ panelId: i + 1, isMeaningful: true, extractionFailed: false, skipReason: null }))
  for (const artwork of [[1], [25], [50], [1, 25, 50]]) {
    const textOnly = new Set(facts.map((f) => f.panelId).filter((id) => !artwork.includes(id)))
    const batches = narrationBatches(facts, textOnly, 20)
    assert.deepEqual(batches.flat(), facts, 'leading, middle and trailing text-only facts are never lost')
    assert.ok(batches.every((batch) => batch.some((f) => !textOnly.has(f.panelId))))
  }
  assert.throws(() => narrationBatches(facts, new Set(facts.map((f) => f.panelId)), 20), /no artwork/)
  assert.throws(() => narrationBatches(facts, new Set(), 0), /positive integer/)
  const prose = '{#3|the man before the gate} waits, and then he leaves.'
  const segments = splitIntoSegments(prose)
  assert.equal(joinSegments(segments, 1, segments.length), prose)
  assert.ok(segments.every((s) => (s.match(/\{/g) ?? []).length === (s.match(/\}/g) ?? []).length))
  console.log('graph.check.ts: narration phases and batches passed')
}
void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
