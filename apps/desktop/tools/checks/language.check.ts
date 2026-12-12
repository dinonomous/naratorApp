/**
 * Pins what a typecheck cannot: that the language registry's English data and the one splitter in
 * shared/language/text.ts behave EXACTLY like the three hardcoded regexes and the abbreviation table they
 * replaced (narration's segment boundary and sentence splits, tags' sentence start, tts' sentence split and
 * title expansion). The old regexes are copied below as the reference; if one side drifts, English narration
 * silently re-cuts.
 */
import assert from 'node:assert/strict'
import { DEFAULT_LANGUAGE, getLanguage, LANGUAGES } from '../../main/shared/language'
import {
  endsSentence,
  expandForSpeech,
  firstSentence,
  segmentBoundary,
  splitForSpeech,
  splitSentences,
} from '../../main/shared/language/text'

const en = getLanguage(DEFAULT_LANGUAGE)

// The English spec is complete.
assert.equal(DEFAULT_LANGUAGE, 'en')
assert.deepEqual(Object.keys(LANGUAGES), ['en'], 'English only until the user unpauses another language')
assert.equal(en.code, 'en')
assert.equal(en.name, 'English')
assert.ok(en.sentenceEnd && en.chunkEnd && en.clauseBreak.punctuation)
assert.ok(en.clauseBreak.before.length > 0 && en.noBreakAfter.length > 0)
assert.deepEqual(en.subtitle, { lineChars: 42, lines: 2, maxSeconds: 6, minSeconds: 0.83 })
assert.equal(Object.keys(en.speechExpansions).length, 7)
assert.throws(() => getLanguage('xx'), /Unknown language "xx"/)

// Fixtures: the sentences from graph/sarvamTts/nameTags checks, plus awkward ones.
const FIXTURES = [
  'He opens the door. The guard backs down, and the room is empty.',
  'One thing happens, then another, and a third, before the end.',
  'He raises his hand, and the ground tears loose, rock, blade, monster. One gem goes dark.',
  'The desert colony. A cave mouth in the canyon.',
  'the Desert colony! A cave mouth.',
  'No. She walks.',
  'Wait... what? Because he said so, until dawn which came late.\nNext line.',
  'A third… and more? Final bit.',
  'He asked Mr. Han, Dr. Lee and Prof. Oh. Nobody answered!',
  '',
  'no end mark',
]

// The old regexes, plus: a title's full stop ("Mr. Han") never ends a sentence.
const T = '(?<!\\b(?:Mr|Mrs|Ms|Dr|Prof|Jr|Sr)\\.)'
const OLD_BOUNDARY = new RegExp(`(?<=[.!?,])${T}\\s+|\\s+(?=(?:and|but|so|then|before|until|which|when|because)\\b)`, 'gi')
for (const f of FIXTURES) {
  assert.deepEqual(
    [...f.matchAll(segmentBoundary(en))].map((m) => [m.index, m[0]]),
    [...f.matchAll(OLD_BOUNDARY)].map((m) => [m.index, m[0]]),
    `boundary: ${f}`,
  )
  assert.deepEqual(splitSentences(f, en), f.split(new RegExp(`(?<=[.!?])${T}\\s+`)), `sentences: ${f}`)
  assert.equal(firstSentence(f, en), f.match(new RegExp(`^.+?[.!?]${T}(?=\\s|$)`, 's'))?.[0] ?? null, `first sentence: ${f}`)
  assert.equal(endsSentence(f, en), /[.!?]$/.test(f), `ends: ${f}`)
  assert.deepEqual(splitForSpeech(f, en), f.split(new RegExp(`(?<=[.!?…])${T}\\s+`)), `speech sentences: ${f}`)
}
assert.deepEqual(splitSentences('Upstairs, Davina and Mr. Angelini wait. He sighs.', en), [
  'Upstairs, Davina and Mr. Angelini wait.',
  'He sighs.',
])
assert.equal(firstSentence('Mr. Angelini hires her. She accepts.', en), 'Mr. Angelini hires her.')
// The ellipsis ends a TTS chunk but not a narration sentence.
assert.deepEqual(splitForSpeech('A third… and more?', en), ['A third…', 'and more?'])
assert.deepEqual(splitSentences('A third… and more?', en), ['A third… and more?'])

const OLD_ABBREV: Record<string, string> = {
  'Mr.': 'Mister',
  'Mrs.': 'Missus',
  'Ms.': 'Miss',
  'Dr.': 'Doctor',
  'Prof.': 'Professor',
  'Jr.': 'Junior',
  'Sr.': 'Senior',
}
assert.deepEqual(en.speechExpansions, OLD_ABBREV)
assert.equal(
  expandForSpeech('Mr. Han met Dr. Lee, Mrs. Kim, Ms. Park, Prof. Oh, Jr. and Sr. Mrx. stays; Mr.Han too.', en),
  'Mister Han met Doctor Lee, Missus Kim, Miss Park, Professor Oh, Junior and Senior Mrx. stays; MisterHan too.',
)

console.log('language.check.ts: all assertions passed')
