/**
 * normalizeShortScript / parseShortScript (plan 32): one assertion group per rule. Plain node, no electron, no DB.
 * Run by `pnpm check`.
 */
import assert from 'node:assert/strict'
import {
  estimateDropAt,
  estimateSeconds,
  normalizeShortScript,
  parseShortScript,
  scriptWords,
  type ShortScriptInput,
} from '../../main/features/shorts/script'
import { SHORTS } from '../../main/features/shorts/shorts.config'

const ctx = {
  seriesTitle: 'Raising Villains',
  panels: new Map([
    [1, { chapterNumber: 1, textOnly: false }],
    [2, { chapterNumber: 1, textOnly: false }],
    [3, { chapterNumber: 1, textOnly: true }],
    [9, { chapterNumber: 5, textOnly: false }],
  ]),
}
const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ')
const sentence = (text: string, extra: object = {}) => ({ text, shots: [{ panelId: 1, atWord: 0, effect: 'push-in' as const }], ...extra })
// 4 sentences x 45 words = 180, inside SHORTS.words, one drop.
type Editable = { chapters: number[]; sentences: NonNullable<ShortScriptInput['sentences']>[number][]; cta: string; postCopy: string }
const valid = (): Editable => ({
  chapters: [1],
  sentences: Array.from({ length: 4 }, (_, i) => sentence(words(45), i === 2 ? { drop: true as const } : {})),
  cta: 'Follow for more.',
  postCopy: 'Raising Villains is great',
})
const run = (input: ShortScriptInput) => normalizeShortScript(input, ctx)
const has = (problems: string[], re: RegExp) => problems.some((p) => re.test(p))

// end to end: a valid script keeps everything and reports nothing; postCopy may name the series
{
  const { script, problems } = run(valid())
  assert.deepEqual(problems, [])
  assert.equal(script.sentences.length, 4)
  assert.equal(scriptWords(script), 180)
  assert.equal(script.cta, 'Follow for more.')
  assert.equal(script.postCopy, 'Raising Villains is great')
}

// shot panel: unknown, outside chapters, text only -> dropped (and the sentence with it when it was the only shot)
{
  for (const panelId of [404, 9, 3]) {
    const input = valid()
    input.sentences[0] = {
      text: words(45),
      shots: [
        { panelId, atWord: 0 },
        { panelId: 2, atWord: 5 },
      ],
    }
    const { script, problems } = run(input)
    assert.equal(has(problems, /panel/), true, `panel ${panelId}`)
    assert.deepEqual(
      script.sentences[0].shots.map((s) => s.panelId),
      [2],
      'the bad shot is gone',
    )
    assert.equal(script.sentences[0].shots[0].atWord, 0, 'the survivor moves to word 0')
    assert.equal(has(problems, /moved from word 5 to word 0/), true)
  }
}

// atWord: not an integer, negative, past the sentence -> dropped
{
  for (const atWord of [1.5, -1, 60, Number.NaN]) {
    const input = valid()
    input.sentences[1] = {
      text: words(45),
      shots: [
        { panelId: 1, atWord: 0 },
        { panelId: 2, atWord },
      ],
    }
    const { script, problems } = run(input)
    assert.equal(script.sentences[1].shots.length, 1, `atWord ${atWord}`)
    assert.equal(has(problems, /outside the sentence/), true)
  }
}

// order and duplicates: sorted by word, the first at a word wins
{
  const input = valid()
  input.sentences[0] = {
    text: words(45),
    shots: [
      { panelId: 2, atWord: 10, effect: 'snap' },
      { panelId: 1, atWord: 0 },
      { panelId: 1, atWord: 10, effect: 'push-in' },
    ],
  }
  const { script, problems } = run(input)
  assert.deepEqual(
    script.sentences[0].shots.map((s) => [s.atWord, s.panelId]),
    [
      [0, 1],
      [10, 2],
    ],
  )
  assert.equal(has(problems, /two shots start at word 10/), true)
}

// effects go through resolveEffect (junk -> auto); flash only kept when set
{
  const input = valid()
  input.sentences[0].shots = [{ panelId: 1, atWord: 0, effect: 'spin' as never, flash: true }]
  const shot = run(input).script.sentences[0].shots[0]
  assert.equal(shot.effect, 'auto')
  assert.equal(shot.flash, true)
  assert.equal('flash' in run(valid()).script.sentences[1].shots[0], false)
}

// a sentence that is empty after cleaning, or has no shots left, is dropped
{
  const input = valid()
  input.sentences.push({ text: ' **  ** ', shots: [{ panelId: 1, atWord: 0 }] }, { text: 'No shots here', shots: [] })
  const { script, problems } = run(input)
  assert.equal(script.sentences.length, 4)
  assert.equal(has(problems, /no text/), true)
  assert.equal(has(problems, /no usable shot/), true)
}

// the series title: a sentence naming it is dropped; the cta resets; matching is case-insensitive and whole-phrase
{
  const input = valid()
  input.sentences.push(sentence('Then raising VILLAINS began.'))
  input.cta = 'Watch raising villains now'
  const { script, problems } = run(input)
  assert.equal(script.sentences.length, 4)
  assert.equal(script.cta, SHORTS.defaultCta)
  assert.equal(has(problems, /names the series; it was left out/), true)
  assert.equal(has(problems, /call to action names the series/), true)
  const near = valid()
  near.sentences.push(sentence('He was raising villainous plans'))
  assert.equal(run(near).script.sentences.length, 5, 'only the whole phrase counts')
}

// em dashes and markdown are cleaned like every spoken line
{
  const input = valid()
  input.sentences[0].text = `**${words(18)}** — ${words(17)}`
  assert.equal(run(input).script.sentences[0].text.includes('—'), false)
}

// total words: a problem, never a trim
{
  const short = run({ ...valid(), sentences: valid().sentences.slice(0, 2) })
  assert.equal(short.script.sentences.length, 2)
  assert.equal(has(short.problems, /90 words/), true)
  const long = valid()
  long.sentences.push(...Array.from({ length: 1 }, () => sentence(words(45))))
  const r = run(long)
  assert.equal(r.script.sentences.length, 5)
  assert.equal(has(r.problems, /225 words/), true)
}

// exactly one drop
{
  const input = valid()
  input.sentences[0].drop = true
  const many = run(input)
  assert.equal(many.script.sentences.filter((s) => s.drop).length, 1)
  assert.equal(many.script.sentences[0].drop, true, 'the first is kept')
  assert.equal(has(many.problems, /more than one drop/), true)
  const none = valid()
  delete none.sentences[2].drop
  assert.equal(has(run(none).problems, /one sentence marked as the drop/), true)
}

// pauseBefore clamps; red keeps only words in the sentence, deduped
{
  const input = valid()
  input.sentences[0] = { ...sentence('He said NO, no way!'), pauseBefore: 9, red: ['no', 'No', 'way', 'banana', ' '] }
  input.sentences[1].pauseBefore = -3
  const { script } = run(input)
  assert.equal(script.sentences[0].pauseBefore, SHORTS.pauseMaxSeconds)
  assert.deepEqual(script.sentences[0].red, ['No', 'way'])
  assert.equal('pauseBefore' in script.sentences[1], false)
}

// parse: garbage and old shapes give an empty script, never a throw
{
  for (const bad of [undefined, null, '', 'not json', '{', '[]', 'null', '{"version":2,"sentences":[]}', '{"sentences":"x"}']) {
    const s = parseShortScript(bad)
    assert.deepEqual(s.sentences, [], String(bad))
    assert.equal(s.cta, SHORTS.defaultCta)
  }
  const round = parseShortScript(JSON.stringify(run(valid()).script))
  assert.equal(round.sentences.length, 4)
  assert.equal(
    parseShortScript('{"version":1,"chapters":[],"sentences":[],"cta":"","postCopy":""}').cta,
    SHORTS.defaultCta,
    'the column default',
  )
}

// flashes: more than the cap is a problem; the cap itself is fine
{
  const withFlashes = (n: number) => {
    const input = valid()
    for (let i = 0; i < n; i++) {
      const target = input.sentences[i % 4]
      target.shots = [...(target.shots ?? []), { panelId: 2, atWord: 1 + Math.floor(i / 4), effect: 'push-in', flash: true }]
    }
    return run(input)
  }
  assert.ok(!has(withFlashes(SHORTS.writer.maxFlashes).problems, /flashes/))
  assert.ok(has(withFlashes(SHORTS.writer.maxFlashes + 1).problems, /flashes/))
}

// estimateSeconds: words + cta at the measured rate, plus held pauses
{
  const { script } = run({ ...valid(), sentences: valid().sentences.map((s, i) => (i === 0 ? { ...s, pauseBefore: 1 } : s)) })
  assert.equal(estimateSeconds(script), (180 + 3) / SHORTS.wordsPerSecond + 1)
  // the drop is sentence 3 (index 2): two sentences of 45 words and the 1 s pause precede it
  assert.equal(estimateDropAt(script), 1 + 90 / SHORTS.wordsPerSecond)
  assert.equal(estimateDropAt({ ...script, sentences: script.sentences.map(({ drop: _d, ...s }) => s) }), null)
}

console.log('shortScript.check: ok')
