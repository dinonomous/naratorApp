/**
 * Story memory as the narrator reads it (main/features/narration/memoryContext.ts, plan 31): which chapters show as
 * one line and which in full, the stand-in line for chapters summarized before lines existed, that nothing from
 * the chapter being narrated or later is ever shown, the character cards' returning flag, and that a `[chN]` tag
 * leaking into narration is never voiced.
 */
import assert from 'node:assert/strict'
import { firstSentence, formatCharacterCards, formatMemoryContext, parseThreads } from '../../main/features/narration/memory/context'
import { cleanNarrationText } from '../../main/features/narration/prompts/common'

const chapters = (n: number, text: (c: number) => string) =>
  Array.from({ length: n }, (_, i) => ({ chapterNumber: i + 1, text: text(i + 1) }))

// Chapter 10 of a series with 12 summarized chapters, lines written for chapters 2+ only.
const memory = formatMemoryContext({
  chapterNumber: 10,
  detailChapters: 3,
  summaries: chapters(12, (c) => `Summary of ${c}. More about ${c}.`),
  lines: chapters(12, (c) => `Line ${c}.`).filter((l) => l.chapterNumber > 1),
  threads: ['Who sent the assassin?'],
})
assert.match(memory, /\[ch1\] Summary of 1\./, "a chapter with no line yet stands in with its summary's first sentence")
assert.match(memory, /\[ch6\] Line 6\./)
assert.doesNotMatch(memory, /\[ch7\]/, 'the last 3 chapters are not one-liners')
assert.match(memory, /Chapter 7: Summary of 7\. More about 7\./, 'the last 3 chapters are read in full')
assert.match(memory, /Chapter 9: /)
assert.doesNotMatch(memory, /(Line|Summary of) (10|11|12)\b/, 'nothing from chapter 10 or later')
assert.match(memory, /### Open Story Threads\n- Who sent the assassin\?/)
assert.match(memory, /never say the tag/, 'the narrator is told what the tags are for')

const first = formatMemoryContext({ chapterNumber: 1, detailChapters: 3, summaries: chapters(5, String), lines: [], threads: [] })
assert.match(first, /This is the beginning of the story\./, 'chapter 1 has no memory, whatever later chapters wrote')

assert.equal(firstSentence('Davina takes the job. Bremerton warns her.'), 'Davina takes the job.')
assert.equal(firstSentence('No full stop at all'), 'No full stop at all')
assert.equal(firstSentence('Mr. Angelini hires her. She accepts.'), 'Mr. Angelini hires her.', 'a title is not a sentence end')

// Cards: the note shows, and the returning rule is stated once, only when someone is returning.
const cards = formatCharacterCards([
  { name: 'Myaon', description: 'cat-tribe archer', note: 'Fell for Alan after he froze her.', returningFrom: 36 },
  { name: 'Alan', description: null },
])
assert.match(cards, /MYAON: cat-tribe archer\nStory so far: Fell for Alan after he froze her\.\nReturning: last seen in chapter 36\./)
assert.match(cards, /ALAN: appearance not yet described/)
assert.equal(cards.match(/A RETURNING character/g)?.length, 1)
assert.doesNotMatch(formatCharacterCards([{ name: 'Alan', description: 'a noble' }]), /RETURNING/)

assert.deepEqual(parseThreads('["a"," ",3,"b"]'), ['a', 'b'])
assert.deepEqual(parseThreads('not json'), [])
assert.deepEqual(parseThreads(undefined), [])

// A tag the narrator copied out of its memory must never reach the voice.
assert.equal(
  cleanNarrationText('Back when she stole the blade [ch12], he swore revenge.'),
  'Back when she stole the blade, he swore revenge.',
)
assert.equal(cleanNarrationText('It started [ch3–9] long ago.'), 'It started long ago.')
assert.equal(cleanNarrationText('A [whisper] stays a word.'), 'A whisper stays a word.', 'other brackets keep their text')

console.log('storyMemory.check.ts: all assertions passed')
