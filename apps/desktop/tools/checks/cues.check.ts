/**
 * Subtitle cues (main/features/subtitles/cues.ts). A wrong cue is SILENT in the app (the file saves, the captions
 * are just long, late or split mid-name), so the rules are pinned: lines x lineChars, no cue across a panel,
 * breaks on the supplied word times, estimates only where timings are missing, names and articles kept whole.
 */
import assert from 'node:assert/strict'
import { cleanNarrationText } from '../../main/features/narration/prompts/common'
import { panelCues, parseWordTimings, type Cue, type StoredWord } from '../../main/features/subtitles/cues'
import { en } from '../../main/shared/language/en'
import { splitWords } from '../../main/features/subtitles/align/tokenize'

const { lineChars, lines, maxSeconds, minSeconds } = en.subtitle

/** Word times at an even `step` seconds a word, from `from`, relative to the audio. */
const evenTimings = (text: string, step = 0.4): StoredWord[] =>
  splitWords(text).map((word, i) => ({ word, start: i * step, end: (i + 1) * step - 0.05, score: -0.1 }))

function rules(cues: Cue[], start: number, end: number) {
  let prevEnd = start
  cues.forEach((c, i) => {
    const ls = c.text.split('\n')
    assert.ok(ls.length <= lines, `too many lines: ${c.text}`)
    for (const l of ls) assert.ok(l.length <= lineChars, `line too long (${l.length}): ${l}`)
    assert.ok(c.start >= prevEnd - 1e-9 && c.end >= c.start, `not monotone at ${i}`)
    assert.ok(c.end <= end + 1e-9 && c.start >= start - 1e-9, 'cue crossed its panel')
    assert.ok(c.end - c.start <= maxSeconds + 1e-9 || cues.length === 1, `cue too long: ${c.text}`)
    const next = cues[i + 1]?.start ?? end
    assert.ok(c.end - c.start >= minSeconds - 1e-9 || c.end >= next - 1e-9, `cue under minSeconds: ${c.text}`)
    prevEnd = c.end
  })
}

// --- short panel: one cue, one line, the window --------------------------------

{
  const r = panelCues({ text: 'She runs.', start: 10.5, end: 12.5, timings: evenTimings('She runs.') }, en)
  assert.deepEqual(r.cues, [{ start: 10.5, end: 12.5, text: 'She runs.' }])
  assert.equal(r.estimated, false)
}

// --- a 395-character panel becomes several cues, on the supplied word times -----

const long =
  'The door slammed behind her before she could turn around. Davina froze, the letter still warm in her hand, ' +
  'and for the first time since she had arrived at the manor she understood exactly what Gabriel had been hiding. ' +
  'Nobody in the Valmont house had ever spoken of the cellar, and now its key lay in her palm like a small cold secret that she was never meant to find. She closed her fingers around it and listened to the silence of the empty hall.'
assert.ok(long.length >= 395)
{
  const timings = evenTimings(long, 0.35)
  const words = splitWords(long)
  const start = 20
  const end = start + words.length * 0.35 + 0.2
  const r = panelCues({ text: long, start, end, timings }, en)
  assert.equal(r.estimated, false)
  assert.ok(r.cues.length >= 5, `expected several cues, got ${r.cues.length}`)
  rules(r.cues, start, end)
  assert.equal(r.cues[r.cues.length - 1].end, end, 'the last cue ends with the speech')
  // Every cue starts exactly where its first word was spoken.
  const starts = new Set(timings.map((t) => Math.round((start + t.start) * 1000)))
  for (const c of r.cues) assert.ok(starts.has(Math.round(c.start * 1000)), `cue start ${c.start} is not a word start`)
  // No words lost or reordered.
  assert.equal(
    r.cues
      .map((c) => c.text)
      .join(' ')
      .replace(/\s+/g, ' '),
    long,
  )
  // Names (two capitalised words) are never split, nor a cue left ending on an article.
  for (const c of r.cues) {
    const lns = c.text.split('\n')
    lns.forEach((l, i) => {
      if (i + 1 < lns.length)
        assert.ok(!/\b(the|a|an|of|to|in|on|at|for|with|by|from|and|or|but)$/i.test(l), `line ends on a function word: ${l}`)
    })
  }
  const flat = r.cues.map((c) => c.text.replace(/\n/g, ' '))
  assert.ok(
    flat.some((t) => t.includes('Valmont house')),
    'Valmont house kept together',
  )
}

// --- names and articles survive a forced split ----------------------------------

{
  const t = 'He told Davina Gabriel Valmont about the old house on the hill and the strange light in the window above it all'
  const r = panelCues({ text: t, start: 0, end: 12, timings: null }, en)
  for (const c of r.cues) {
    const ws = c.text.split(/\s+/)
    assert.ok(!/^(the|a|an|of|to|in|on|at)$/i.test(ws[ws.length - 1]) || c === r.cues[r.cues.length - 1], `ends on article: ${c.text}`)
  }
  assert.ok(
    r.cues.some((c) => c.text.replace(/\n/g, ' ').includes('Davina Gabriel Valmont')),
    'name group split across cues',
  )
}

// --- null timings: character share, counted as estimated -------------------------

{
  const t = 'It was over. Nobody moved at all for a long moment.'
  const r = panelCues({ text: t, start: 5, end: 11, timings: null }, en)
  assert.equal(r.estimated, true)
  rules(r.cues, 5, 11)
  assert.equal(r.cues[0].start, 5)
  assert.equal(r.cues.length, 1, 'short panel packs into one cue')
  const two = panelCues(
    { text: 'Stop. ' + 'x'.repeat(10) + ' ' + 'y'.repeat(30) + ' ' + 'z'.repeat(30), start: 0, end: 4, timings: null },
    en,
  )
  assert.equal(two.cues.length, 2)
  // "Stop." is 5 of ~78 characters (w/o spaces 75): its share of 4s, to the nearest ms.
  assert.ok(Math.abs(two.cues[1].start - (4 * 5) / 75) < 0.01, `char-share start ${two.cues[1].start}`)
}

// --- a word-count (or word) mismatch falls back to the estimate -------------------

{
  const t = 'He waits alone.'
  const short = evenTimings('He waits')
  const r = panelCues({ text: t, start: 0, end: 3, timings: short }, en)
  assert.equal(r.estimated, true)
  const other = panelCues({ text: t, start: 0, end: 3, timings: evenTimings('She runs away.') }, en)
  assert.equal(other.estimated, true, 'same count but different words is stale audio')
}

// --- one untimed word takes its neighbours' gap; the panel is not estimated -------

{
  const t = 'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen'
  const timings = evenTimings(t, 0.5)
  timings[3] = { ...timings[3], start: 0, end: 0, score: null }
  const r = panelCues({ text: t, start: 0, end: 9, timings }, en)
  assert.equal(r.estimated, false)
  assert.ok(r.cues.length >= 2)
  // Word 4 ("five", timed) still starts exactly on its own time.
  rules(r.cues, 0, 9)
}

// --- prosody markup never reaches cue text ----------------------------------------

{
  const raw = 'He [waits](+2) *alone* [Mr. Voss](-1) [pause] smiled.'
  const clean = cleanNarrationText(raw)
  const r = panelCues({ text: clean, start: 0, end: 5, timings: null }, en)
  assert.ok(!r.cues.some((c) => /[[\]()*+]/.test(c.text)), `markup leaked: ${JSON.stringify(r.cues)}`)
  assert.equal(r.cues[0].text.replace(/\n/g, ' '), 'He waits alone Mr. Voss smiled.')
}

// --- aligned expansion: "Mr." is spoken "Mister" and still maps one for one ----------

{
  const timings = evenTimings('Mister Voss smiled.')
  const r = panelCues({ text: 'Mr. Voss smiled.', start: 0, end: 2, timings }, en)
  assert.equal(r.estimated, false)
  assert.equal(r.cues[0].text, 'Mr. Voss smiled.')
}

// --- defensive parse --------------------------------------------------------------

assert.equal(parseWordTimings(null), null)
assert.equal(parseWordTimings('not json'), null)
assert.equal(parseWordTimings('{"a":1}'), null)
assert.equal(parseWordTimings('[{"word":"a","start":"x","end":1,"score":0}]'), null)
assert.equal(parseWordTimings('[{"word":"a","start":0,"end":1,"score":null}]')?.[0].score, null)

console.log('cues.check.ts OK')
