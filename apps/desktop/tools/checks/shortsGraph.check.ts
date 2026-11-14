/**
 * The Shorts writer graph's flow with stub models (plan 32 S7): scope validates its chapters, write then tag then
 * check, a script that breaks a rule goes back once (write + tag again, problems listed), tag's ranges come out
 * disjoint and complete in the model's own order, and a script that still has problems is returned, not thrown.
 * Plain node, no model, no DB.
 */
import assert from 'node:assert/strict'
import { createShortsGraph } from '../../main/features/shorts/graph'
import { buildScopePrompt, parseWriting, TagSchema } from '../../main/features/shorts/prompts'

const ctx = {
  seriesTitle: 'Raising Villains',
  panels: new Map<number, { chapterNumber: number; textOnly: boolean }>([
    ...[3, 4, 5, 6, 7].map((id): [number, { chapterNumber: number; textOnly: boolean }] => [id, { chapterNumber: 1, textOnly: false }]),
    [50, { chapterNumber: 1, textOnly: true }],
    [101, { chapterNumber: 5, textOnly: false }],
    [900, { chapterNumber: 9, textOnly: false }],
  ]),
}
const text = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(' ')
const writing = (words: number, withDrop: boolean) =>
  [
    `${text(words, 'a')}.`,
    `${text(words, 'b')}.`,
    `${withDrop ? '[DROP] ' : ''}${text(words, 'c')}.`,
    `[PAUSE 0.5] ${text(words - 2, 'd')} *key* word.`,
    'CTA: Full recap on my channel.',
    'POST: a caption',
  ].join('\n')

type Shot = { sentence: number; panelId: number; from: number; to: number; effect?: string; flash?: boolean }
const tagAnswer = (): { shots: Shot[] } => ({
  shots: [
    { sentence: 1, panelId: 7, from: 1, to: 20 }, // model order, not id order
    { sentence: 1, panelId: 3, from: 15, to: 40, effect: 'snap', flash: true }, // overlaps the first: starts after it
    { sentence: 2, panelId: 4, from: 5, to: 10 }, // words 1-4 are stranded: coverAllSegments gives them to it
    { sentence: 3, panelId: 50, from: 1, to: 10 }, // text only: dropped, its words go to the next panel
    { sentence: 3, panelId: 999, from: 1, to: 10 }, // unknown: dropped
    { sentence: 3, panelId: 5, from: 11, to: 99 },
    { sentence: 4, panelId: 6, from: 1, to: 500, effect: 'sweep' }, // `sweep` is not a short motion: push-in
  ],
})

function run(writes: string[]) {
  const calls: string[] = []
  const prompts: Record<string, string[]> = { write: [], tag: [] }
  let w = 0
  const scopeAnswers = [
    { chapters: [1, 77], hook: 'bad: 77 is not narrated', title: '' },
    { chapters: [5, 1], hook: 'The twist', title: 'He did it' },
  ]
  const graph = createShortsGraph({
    general: {
      model: 'stub',
      generateParsed: async <T extends Record<string, unknown>>(
        prompt: string,
        _schema: unknown,
        options?: { accept?: (v: T) => boolean },
      ) => {
        if (prompt.startsWith('You are choosing')) {
          calls.push('scope')
          let a = scopeAnswers.shift()!
          while (options?.accept && !options.accept(a as unknown as T) && scopeAnswers.length) a = scopeAnswers.shift()!
          return a as unknown as T
        }
        calls.push('tag')
        prompts.tag.push(prompt)
        return TagSchema.parse(tagAnswer()) as unknown as T
      },
    },
    narrate: {
      model: 'stub',
      generate: async (prompt) => {
        calls.push('write')
        prompts.write.push(prompt)
        return writes[Math.min(w++, writes.length - 1)]
      },
    },
    narrated: [1, 5, 9],
    seriesPart: () => 'SERIES',
    chaptersPart: (c) => `CHAPTERS ${c.join(',')}`,
    context: () => ctx,
    logger: { info: () => {}, warn: () => {} },
  })
  return { graph, calls, prompts }
}

async function main() {
  // 1. A first draft that is too short with no drop goes back once; the second passes.
  {
    const { graph, calls, prompts } = run([writing(30, false), writing(44, true)])
    const r = await graph.run({ direction: 'comedy' })
    assert.deepEqual(calls, ['scope', 'write', 'tag', 'write', 'tag'], 'node order: scope, write, tag, then write + tag once more')
    assert.match(prompts.write[1], /THE LAST ATTEMPT BROKE THESE RULES/)
    assert.match(prompts.write[1], /needs one sentence marked as the drop/)
    assert.match(prompts.tag[1], /words; a short runs/, 'tag sees the problems too')
    assert.doesNotMatch(prompts.write[0], /BROKE THESE RULES/)
    assert.deepEqual(r.script.chapters, [1, 5], 'scope: 77 is not narrated, so that answer was rejected; chapters sorted')
    assert.equal(r.title, 'He did it')
    assert.deepEqual(r.problems, [])
    assert.equal(r.script.sentences.filter((s) => s.drop).length, 1)
    assert.equal(r.script.cta, 'Full recap on my channel.')
    assert.equal(r.script.postCopy, 'a caption')
    const [s1, s2, s3, s4] = r.script.sentences
    // s1: panel 7 words 1-20, then panel 3 clamped to start at word 21 (atWord 20): order kept, no overlap
    assert.deepEqual(
      s1.shots.map((s) => [s.panelId, s.atWord, s.effect, !!s.flash]),
      [
        [7, 0, 'push-in', false],
        [3, 20, 'snap', true],
      ],
    )
    assert.deepEqual(
      s2.shots.map((s) => [s.panelId, s.atWord]),
      [[4, 0]],
      'stranded leading words go to the first range',
    )
    assert.deepEqual(
      s3.shots.map((s) => [s.panelId, s.atWord]),
      [[5, 0]],
      'unusable panels dropped before the ranges are fixed',
    )
    assert.deepEqual(
      s4.shots.map((s) => [s.panelId, s.effect]),
      [[6, 'push-in']],
      'an effect outside the shorts set falls back',
    )
    assert.equal(s4.pauseBefore, 0.5)
    assert.deepEqual(s4.red, ['key'])
  }

  // 2. A script that still has problems after the one revise is returned, not thrown.
  {
    const { graph, calls } = run([writing(30, false)])
    const r = await graph.run({ direction: '' })
    assert.equal(calls.filter((c) => c === 'write').length, 2, 'revised exactly once')
    assert.ok(r.problems.length > 0)
    assert.ok(r.problems.some((p) => /drop/.test(p)))
    assert.equal(r.script.sentences.length, 4, 'the draft is still there for the editor')
  }

  // 3. Nothing narrated: refuse before any model call.
  {
    const calls: string[] = []
    const graph = createShortsGraph({
      general: { generateParsed: async () => (calls.push('x'), {} as never) },
      narrate: { generate: async () => (calls.push('x'), '') },
      narrated: [],
      seriesPart: () => '',
      chaptersPart: () => '',
      context: () => ctx,
      logger: { info: () => {}, warn: () => {} },
    })
    await assert.rejects(() => graph.run({ direction: '' }), /No chapter of this series has narration/)
    assert.equal(calls.length, 0)
  }

  // 4. A range the creator fixed is kept whatever scope answers, and an un-narrated one is refused before any call.
  {
    const { graph, calls } = run([writing(44, true)])
    const r = await graph.run({ direction: '', chapters: [9, 1] })
    assert.deepEqual(r.script.chapters, [1, 9], 'the picked chapters, sorted, not the scope answer [1, 77]')
    assert.equal(calls.filter((c) => c === 'scope').length, 1, 'scope still ran for the hook and title')
    await assert.rejects(() => run([writing(44, true)]).graph.run({ direction: '', chapters: [1, 4] }), /Chapter 4 has no narration/)
  }
}

// parseWriting: markers leave, words stay; tolerant of bullets and fences.
{
  const w = parseWriting('```\n1. [DROP] [PAUSE 0.8] He *really* meant *it now*.\n- Second line.\n```\nCTA: Go.\nPOST: hi')
  assert.deepEqual(w.sentences[0], { text: 'He really meant it now.', drop: true, pauseBefore: 0.8, red: ['really', 'it', 'now'] })
  assert.equal(w.sentences.length, 2)
  assert.equal(w.cta, 'Go.')
  assert.equal(w.postCopy, 'hi')
}

// The scope prompt has no rules section, so it must not point at "the rules below" (the write prompt does have them).
assert.ok(!buildScopePrompt('SERIES').includes('rules below'), 'the scope prompt points at rules it does not have')

main().then(() => console.log('shortsGraph.check OK'))
