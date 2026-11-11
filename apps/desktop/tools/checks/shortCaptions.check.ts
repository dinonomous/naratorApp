/** Shorts captions (plan 32, S6): grouping, colour precedence, state timing, the ffconcat list. Plain node. */
import assert from 'node:assert/strict'
import { SHORTS } from '../../main/features/shorts/shorts.config'
import { captionConcat, captionStates, groupCaptionWords, type CaptionWord } from '../../main/features/subtitles/captionStates'
import { buildTimeline } from '../../main/features/shorts/timeline'
import type { ShortScript } from '../../main/features/shorts/script'

const o = SHORTS.captions
const near = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`)
function words(text: string, sentence = 0, step = 0.3, from = 0): CaptionWord[] {
  return text.split(' ').map((t, i) => ({ text: t, start: from + i * step, end: from + i * step + 0.25, sentence }))
}
const texts = (g: CaptionWord[][]) => g.map((x) => x.map((w) => w.text).join(' '))

// ── grouping: 1-3 words, break after punctuation, break over 14 chars, new sentence ──
assert.deepEqual(texts(groupCaptionWords(words('a b c d e'), o)), ['a b c', 'd e'], 'at most three words')
assert.deepEqual(
  texts(groupCaptionWords(words('He ran, then fell down.'), o)),
  ['He ran,', 'then fell', 'down.'],
  'a comma ends a group, 15 characters do not fit',
)
assert.deepEqual(texts(groupCaptionWords(words('Wait! What? No.'), o)), ['Wait!', 'What?', 'No.'], '! ? . end groups')
assert.deepEqual(texts(groupCaptionWords(words('kill; or: die'), o)), ['kill;', 'or:', 'die'], '; and :')
assert.deepEqual(
  texts(groupCaptionWords(words('"Stop," he said'), o)),
  ['"Stop,"', 'he said'],
  'a closing quote after punctuation still breaks',
)
// "abcdefgh ijklmn" = 15 chars > 14: the second word starts a new group; exactly 14 stays together
assert.deepEqual(texts(groupCaptionWords(words('abcdefgh ijklmn'), o)), ['abcdefgh', 'ijklmn'])
assert.deepEqual(texts(groupCaptionWords(words('abcdefgh ijklm'), o)), ['abcdefgh ijklm'], '14 characters fit')
assert.deepEqual(texts(groupCaptionWords(words('extraordinarily big'), o)), ['extraordinarily', 'big'], 'a long single word stands alone')
assert.deepEqual(
  texts(groupCaptionWords([...words('one two', 0), ...words('three', 1, 0.3, 1)], o)),
  ['one two', 'three'],
  'a group never spans a sentence',
)

// ── states: one per word, lit word yellow, red words red, rest white, caps ──
const red = new Map([[0, ['Blade.', 'kill']]])
{
  const w = words('the blade cut deep.')
  const s = captionStates(w, red, 1.5, o)
  assert.equal(s.length, 4, 'one state per word')
  const view = (i: number) => s[i].spans.map((x) => `${x.text}:${x.color}`).join('|')
  // group 1 = THE BLADE CUT (3 words), group 2 = DEEP.
  assert.equal(
    view(0),
    `THE:${o.yellow}| :${o.white}|BLADE:${o.red}| :${o.white}|CUT:${o.white}`,
    'red matches ignoring case and punctuation',
  )
  assert.equal(view(1), `THE:${o.white}| :${o.white}|BLADE:${o.red}| :${o.white}|CUT:${o.white}`, 'red stays red while spoken')
  assert.equal(view(2), `THE:${o.white}| :${o.white}|BLADE:${o.red}| :${o.white}|CUT:${o.yellow}`)
  assert.equal(view(3), `DEEP.:${o.yellow}`)
  near(s[0].start, 0, 'starts at its word')
  near(s[0].end, 0.3, 'ends at the next word')
  near(s[2].end, 0.9, 'the group last state runs to the next group first word')
  near(s[3].start, 0.9, 'last group')
  near(s[3].end, 1.5, 'the very last state runs to the reel end')
  near(captionStates(w, red, 2, o)[3].end, 1.15, 'unless the tail is silence longer than the threshold')
  assert.equal(captionStates(w, new Map(), 1.5, o)[0].spans[2].color, o.white, 'no red words, white')
  assert.equal(captionStates(w, new Map([[1, ['blade']]]), 1.5, o)[0].spans[2].color, o.white, 'red belongs to its own sentence')
}

// ── long gaps show nothing ──
{
  const w = [...words('one two', 0), { text: 'three', start: 3, end: 3.4, sentence: 1 }]
  const s = captionStates(w, new Map(), 5, o)
  near(s[1].end, 0.55, 'a gap over the threshold ends the state with its word')
  near(s[2].start, 3, 'next group')
  near(s[2].end, 3.4, 'and the last word before a long silence to the reel end ends with the word')
  const short = captionStates([...words('one two', 0), { text: 'x', start: 1, end: 1.2, sentence: 1 }], new Map(), 5, o)
  near(short[1].end, 1, 'a gap under the threshold holds the last word')
}

// ── the ffconcat list ──
{
  const txt = captionConcat(
    [
      { start: 0.5, end: 1.0, file: '/t/a.png' },
      { start: 1.0, end: 1.5, file: '/t/b.png' },
      { start: 2.0, end: 2.4, file: "/t/it's.png" },
    ],
    '/t/blank.png',
    3,
  )
  assert.equal(
    txt,
    [
      'ffconcat version 1.0',
      "file '/t/blank.png'",
      'duration 0.500',
      "file '/t/a.png'",
      'duration 0.500',
      "file '/t/b.png'",
      'duration 0.500',
      "file '/t/blank.png'",
      'duration 0.500',
      "file '/t/it'\\''s.png'",
      'duration 0.400',
      "file '/t/blank.png'",
      'duration 0.600',
      "file '/t/blank.png'",
      '',
    ].join('\n'),
    'blank gaps, durations summing to the reel, the last file repeated, quotes escaped',
  )
  assert.equal(
    captionConcat([], '/t/blank.png', 3)
      .split('\n')
      .filter((l) => l.startsWith('duration'))
      .join(),
    'duration 3.000',
  )
  // durations always sum to the total
  const sum = txt
    .split('\n')
    .filter((l) => l.startsWith('duration'))
    .reduce((n, l) => n + Number(l.slice(9)), 0)
  near(sum, 3, 'durations sum to the reel')
}

// ── timeline.words: reel seconds with the splices applied, sentence index, cta last ──
{
  const shot = { panelId: 1, atWord: 0, effect: 'push-in' as const }
  const script: ShortScript = {
    version: 1,
    chapters: [1],
    sentences: [
      { text: 'One two three four.', shots: [shot] },
      { text: 'Five six seven.', pauseBefore: 1, shots: [{ ...shot, panelId: 2 }] },
    ],
    cta: 'Follow now.',
    postCopy: '',
  }
  const spans = Array.from({ length: 9 }, (_, i) => ({ start: 0.6 * i, end: 0.6 * i + 0.5 }))
  const t = buildTimeline(script, spans, 5.4)
  assert.equal(t.words.length, 9)
  assert.deepEqual(
    t.words.map((x) => x.sentence),
    [0, 0, 0, 0, 1, 1, 1, 2, 2],
    'the cta is sentence index sentences.length',
  )
  assert.equal(t.words[0].text, 'One')
  near(t.words[3].start, 1.8, 'before the splice: unshifted')
  near(t.words[4].start, 2.4 + 1, 'after the splice: shifted by the pause')
  near(t.words[4].end, 2.9 + 1, 'end shifted too')
  near(t.words[8].end, 4.8 + 0.5 + 1, 'cta word')
  // the caption states use exactly the shot cuts' clock: the shot at word 4's sentence starts where its caption does
  const cuts = new Map(script.sentences.map((s, i) => [i, s.red ?? []]))
  assert.equal(captionStates(t.words, cuts, t.durationSeconds, o).length, 9)
}

console.log('shortCaptions.check: ok')
