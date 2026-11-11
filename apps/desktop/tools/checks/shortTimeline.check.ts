/** Shorts timeline (plan 32, S4): word mapping, splices, shot times, drop lead, beat snapping. Plain node, no models. */
import assert from 'node:assert/strict'
import { getLanguage } from '../../main/shared/language'
import { expandForSpeech } from '../../main/shared/language/text'
import { splitWords } from '../../main/features/subtitles/align/tokenize'
import { SHORTS } from '../../main/features/shorts/shorts.config'
import type { ShortScript } from '../../main/features/shorts/script'
import { buildTimeline, mapScriptWords, shotFrames, spliceSilence, voiceText, type AlignedWord } from '../../main/features/shorts/timeline'

const en = getLanguage('en')
// The real per-word transform minus the electron-bound cleaner: expansion, then the aligner's own splitter.
const count = (w: string) => splitWords(expandForSpeech(w, en)).length
const near = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`)
function w(start: number, end: number, score: number | null = -1): AlignedWord {
  return { start, end, score }
}

// ── mapping: number, abbreviation, punctuation-only token, ellipsis split ────
{
  // script: "Mr. Kim paid 10 - then… left"  -> aligned: Mister Kim paid 10 - then… left? splitWords splits after "…"
  const script = ['Mr.', 'Kim', 'paid', '10', '-', 'then…left']
  assert.deepEqual(script.map(count), [1, 1, 1, 1, 1, 2], '"Mr." and "10" keep their count; an ellipsis splits a word')
  const aligned = [w(0, 0.4), w(0.5, 0.8), w(0.9, 1.2), w(1.3, 1.6), w(1.6, 1.6, -Infinity), w(2.0, 2.3), w(2.4, 2.8)]
  const spans = mapScriptWords(script, count, aligned, 3)
  assert.equal(spans.length, 6)
  assert.deepEqual(spans[0], { start: 0, end: 0.4 })
  assert.deepEqual(spans[3], { start: 1.3, end: 1.6 })
  near(spans[4].start, 1.6, 'untimed "-" starts at the previous end')
  near(spans[4].end, 2.0, 'and ends at the next timed start')
  assert.deepEqual(spans[5], { start: 2.0, end: 2.8 }, 'a split word spans all of its spoken words')

  // a run of untimed words is shared evenly; stored JSON gives null scores
  const run = mapScriptWords(['a', '&', '&', 'b'], count, [w(0, 1), w(1, 1, null), w(1, 1, -Infinity), w(4, 5)], 5)
  near(run[1].start, 1, 'run start')
  near(run[1].end, 2.5, 'first of two untimed')
  near(run[2].end, 4, 'second of two untimed')
  // untimed at the very end runs to the voice end; at the start from 0
  const edges = mapScriptWords(['x', 'a', 'y'], count, [w(0, 0, -Infinity), w(1, 2), w(2, 2, -Infinity)], 3)
  assert.deepEqual([edges[0].start, edges[0].end, edges[2].start, edges[2].end], [0, 1, 2, 3])
  // a word that is spoken as nothing (count 0) sits at the previous word's end
  const gone = mapScriptWords(['a', '[x]', 'b'], (s) => (s === '[x]' ? 0 : 1), [w(0, 1), w(2, 3)], 3)
  assert.deepEqual(gone[1], { start: 1, end: 1 })
  assert.deepEqual(gone[2], { start: 2, end: 3 })
  // mismatch or no alignment: shares the voice by length, covering it exactly
  for (const bad of [null, [w(0, 1)]]) {
    const s = mapScriptWords(['ab', 'cdef'], count, bad, 6)
    assert.deepEqual(s, [
      { start: 0, end: 2 },
      { start: 2, end: 6 },
    ])
  }
}

// ── a script with pauses, a drop and a cta ───────────────────────────────────
const shot = (panelId: number, atWord: number, flash?: true) => ({
  panelId,
  atWord,
  effect: 'push-in' as const,
  ...(flash ? { flash } : {}),
})
const script: ShortScript = {
  version: 1,
  chapters: [1],
  sentences: [
    { text: 'One two three four.', shots: [shot(1, 0), shot(2, 2)] },
    { text: 'Five six seven.', pauseBefore: 1, drop: true, shots: [shot(3, 0, true)] },
    { text: 'Eight nine.', shots: [shot(4, 0), shot(5, 1)] },
  ],
  cta: 'Follow now.',
  postCopy: '',
}
// 4 + 3 + 2 + 2 = 11 words, 0.5 s each, 0.1 s gaps: word i starts at 0.6 i
const spans = Array.from({ length: 11 }, (_, i) => ({ start: 0.6 * i, end: 0.6 * i + 0.5 }))
const voiceSeconds = 6.6

{
  const v = voiceText(script)
  assert.equal(v.text, 'One two three four. Five six seven. Eight nine. Follow now.')
  assert.equal(v.words.length, 11)
  assert.deepEqual(v.sentenceFirst, [0, 4, 7])
  assert.equal(v.ctaFirst, 9)
  assert.equal(voiceText({ sentences: script.sentences, cta: '' }).words.length, 9, 'no cta, no words')
}

{
  const t = buildTimeline(script, spans, voiceSeconds)
  assert.equal(t.splices.length, 1)
  near(t.splices[0].seconds, 1, 'splice length')
  near(t.splices[0].at, (spans[3].end + spans[4].start) / 2, 'silence goes in the gap before the sentence')
  near(t.durationSeconds, voiceSeconds + 1 + SHORTS.timeline.tailSeconds, 'duration')
  assert.equal(t.musicStartSeconds, null)
  assert.equal(t.dropAtSeconds, null)
  assert.equal(t.shots[0].start, 0, 'first shot at 0')
  near(t.shots[1].start, spans[2].start, 'second shot at its word')
  near(t.shots[2].start, spans[4].start + 1, 'later times shift by the pause')
  assert.equal(t.shots[2].flash, true)
  near(t.shots[3].start, spans[7].start + 1, 'shift persists')
  near(t.shots[4].start, spans[8].start + 1, 'shot at word 1 of the last sentence')
  for (let i = 0; i < t.shots.length - 1; i++) assert.equal(t.shots[i].end, t.shots[i + 1].start, 'each shot ends where the next starts')
  near(t.shots.at(-1)!.end, t.durationSeconds, 'the last shot holds through the cta and the tail')
  assert.ok(t.shots.at(-1)!.end - t.shots.at(-1)!.start > spans[10].end - spans[8].start, 'it outlasts the cta')
  assert.throws(() => buildTimeline(script, spans.slice(1), voiceSeconds), /word times/)
}

// ── spliceSilence ─────────────────────────────────────────────────────────────
{
  const out = spliceSilence(Float32Array.from([1, 1, 1, 1]), 4, [{ at: 0.5, seconds: 0.5 }])
  assert.deepEqual([...out], [1, 1, 0, 0, 1, 1])
  assert.deepEqual([...spliceSilence(Float32Array.from([1, 1]), 2, [{ at: 0, seconds: 1 }])], [0, 0, 1, 1], 'at 0: leading silence')
  assert.equal(spliceSilence(Float32Array.from([1, 1]), 2, []).length, 2)
  assert.equal(
    spliceSilence(Float32Array.from([1, 1, 1, 1]), 4, [
      { at: 99, seconds: 0.25 },
      { at: 0.25, seconds: 0.25 },
    ]).length,
    6,
  )
  // the splice agrees with the timeline's shift: a word at original time t lands at t + silence before it
  const t = buildTimeline(script, spans, voiceSeconds)
  const rate = 100
  const voice = new Float32Array(Math.round(voiceSeconds * rate)).fill(1)
  const spliced = spliceSilence(voice, rate, t.splices)
  near(spliced.length / rate, voiceSeconds + 1, 'spliced length')
  const firstSilent = spliced.indexOf(0)
  near(firstSilent / rate, t.splices[0].at, 'silence starts at the splice point')
  assert.ok(
    firstSilent / rate < t.shots[2].start && t.shots[2].start < (firstSilent + 100) / rate + 0.5,
    'the pause shot starts after the silence begins',
  )
}

// ── music: drop lead and snapping ─────────────────────────────────────────────
{
  const bpm = 120 // beat 0.5 s
  const noBeats = buildTimeline(script, spans, voiceSeconds, { beats: [], bpm, dropSeconds: 26 })
  const dropSentenceStart = spans[4].start + 1
  near(noBeats.dropAtSeconds!, dropSentenceStart - 0.5, 'the drop lands one beat before its sentence')
  near(noBeats.musicStartSeconds!, 26 - (dropSentenceStart - 0.5), 'track second at reel 0')
  near(
    buildTimeline(script, spans, voiceSeconds, { beats: [], bpm: null, dropSeconds: 26 }).dropAtSeconds!,
    dropSentenceStart - SHORTS.timeline.defaultBeatSeconds,
    'no tempo: the default beat',
  )
  assert.deepEqual(
    noBeats.shots.map((s) => s.start),
    buildTimeline(script, spans, voiceSeconds).shots.map((s) => s.start),
    'no beats, no snapping',
  )

  // beats that sit 0.08 s off cut 1 (in window) and 0.3 s off cut 3 (out of window), in track time
  const base = buildTimeline(script, spans, voiceSeconds)
  const startAt = noBeats.musicStartSeconds!
  const track = (reel: number) => reel + startAt
  const snapped = buildTimeline(script, spans, voiceSeconds, {
    beats: [track(base.shots[1].start + 0.08), track(base.shots[3].start + 0.3)],
    bpm,
    dropSeconds: 26,
  })
  near(snapped.shots[1].start, base.shots[1].start + 0.08, 'a cut within the window moves to the beat')
  near(snapped.shots[3].start, base.shots[3].start, 'a cut outside the window stays')
  assert.equal(snapped.shots[0].start, 0, 'time 0 never snaps')
  near(snapped.shots[0].end, snapped.shots[1].start, 'shots still tile')

  // the nearer of two beats wins; a beat that would crowd the previous cut is refused
  const two = buildTimeline(script, spans, voiceSeconds, {
    beats: [track(base.shots[1].start - 0.1), track(base.shots[1].start + 0.03)],
    bpm,
    dropSeconds: 26,
  })
  near(two.shots[1].start, base.shots[1].start + 0.03, 'nearest beat')
  const crowd = buildTimeline(script, spans, voiceSeconds, { beats: [track(base.shots[1].start - 0.11)], bpm, dropSeconds: 26 })
  assert.equal(crowd.shots[1].start, base.shots[1].start - 0.11, 'control: 0.11 s earlier is allowed when the shot stays long enough')
  const tight = [{ text: 'A b c d.', drop: true as const, shots: [shot(1, 0), shot(2, 1)] }]
  const tightSpans = [0, 0.1, 0.2, 0.3].map((s) => ({ start: s, end: s + 0.09 }))
  const tt = buildTimeline({ ...script, sentences: tight, cta: '' }, tightSpans, 0.4, {
    beats: [0.05 + 100, 0.12 + 100],
    bpm,
    dropSeconds: 0.5 + 100 - 0.4 + 0.4,
  })
  assert.ok(
    tt.shots[1].start - tt.shots[0].start >= SHORTS.timeline.minShotSeconds || tt.shots[1].start === 0.1,
    'a snap never leaves a shot under the minimum',
  )

  // a script with no drop sentence: music is given, nothing to anchor, nothing moves
  const noDrop = buildTimeline({ ...script, sentences: script.sentences.map(({ drop: _d, ...s }) => s) }, spans, voiceSeconds, {
    beats: [1],
    bpm,
    dropSeconds: 26,
  })
  assert.equal(noDrop.musicStartSeconds, null)
}

// ── the drop sentence opens the reel: silence at the head makes room for the lead ───
{
  const first: ShortScript = {
    ...script,
    sentences: [{ ...script.sentences[0], drop: true }, { ...script.sentences[1], drop: undefined }, script.sentences[2]],
  }
  // sentence 0 starts at 0.0 s; one beat (0.5 s at 120 bpm) must precede it
  const t = buildTimeline(first, spans, voiceSeconds, { beats: [], bpm: 120, dropSeconds: 20 })
  near(t.dropAtSeconds!, 0, 'the drop lands at reel 0, never before it')
  near(t.musicStartSeconds!, 20, 'so the track starts at the drop')
  assert.equal(t.splices.length, 2, 'the pause before sentence 2 and the lead')
  assert.equal(t.splices.filter((s) => s.at === 0).length, 1, 'the lead is a splice at 0')
  near(
    t.splices.filter((s) => s.at === 0).reduce((a, s) => a + s.seconds, 0),
    0.5,
    'half a second of silence at the head',
  )
  near(t.shots[1].start, spans[2].start + 0.5, 'every cut shifts by the lead')
  assert.equal(t.shots[0].start, 0)
  // enough room already (sentence at 2 s): no lead added
  const later = buildTimeline(
    { ...script, sentences: [script.sentences[0], { ...script.sentences[1], drop: true }, script.sentences[2]] },
    spans,
    voiceSeconds,
    { beats: [], bpm: 120, dropSeconds: 20 },
  )
  assert.equal(later.splices.length, 1, 'only the pause')
  // a short lead-less script without music never gets one
  assert.equal(buildTimeline(first, spans, voiceSeconds).splices.length, 1)
}

// ── frame-exact shot lengths ─────────────────────────────────────────────────
{
  const frames = shotFrames([{ start: 0 }, { start: 1.37 }, { start: 2.7 }, { start: 2.71 }], 5.01, 30)
  assert.deepEqual(frames, [41, 40, 1, 68], 'differences of rounded cuts')
  assert.equal(
    frames.reduce((a, b) => a + b, 0),
    Math.round(5.01 * 30),
    'they add up to the reel, so nothing drifts',
  )
  assert.deepEqual(shotFrames([{ start: 0 }, { start: 0 }, { start: 0 }], 0.05, 30), [1, 1, 1], 'never under a frame')
}

console.log('shortTimeline.check: ok')
