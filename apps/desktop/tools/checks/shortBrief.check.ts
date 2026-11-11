/**
 * The brief's sizes (plan 32 S7): the series part must stay cheap for scope (60 chapters under 8k tokens) and the
 * chapters part affordable for write + tag (8 chapters under 24k), with realistic line lengths. chars / 4.
 */
import assert from 'node:assert/strict'
import { clipWords, estimateTokens, formatChaptersPart, formatSeriesPart, type BriefPanel } from '../../main/features/shorts/brief'

const sentence = (words: number) =>
  Array.from({ length: words }, (_, i) => ['quietly', 'the', 'young', 'duke', 'decides', 'against'][i % 6]).join(' ')

// Story-memory lines run ~25 words; summaries' first sentence can be longer. Thread lines ~20 words.
const series = formatSeriesPart({
  cast: Array.from({ length: 25 }, (_, i) => `Character${i}`),
  direction: 'x'.repeat(900),
  threads: Array.from({ length: 12 }, () => sentence(22)),
  chapters: Array.from({ length: 60 }, (_, i) => ({ chapterNumber: i + 1, line: sentence(35) })),
  maxDirection: 600,
})
const seriesTokens = estimateTokens(series)

// A chapter of 70 clip panels (a long one), scenes clipped to 20 words, a few named faces.
const panel = (id: number): BriefPanel => ({
  id,
  ratio: 0.5 + (id % 7) / 10,
  faces: id % 3 === 0 ? ['Alan', 'Beatrice'] : [],
  scene: clipWords(sentence(40), 20),
})
const chapters = formatChaptersPart(
  Array.from({ length: 8 }, (_, c) => ({ chapterNumber: c + 1, panels: Array.from({ length: 70 }, (_, i) => panel(10000 + c * 100 + i)) })),
)
const chapterTokens = estimateTokens(chapters)

console.log(`series part, 60 chapters: ${series.length} chars ~${seriesTokens} tokens (limit 8000)`)
console.log(`chapters part, 8 chapters x 70 panels: ${chapters.length} chars ~${chapterTokens} tokens (limit 24000)`)
assert.ok(seriesTokens < 8000)
assert.ok(chapterTokens < 24000)
assert.ok(series.includes("CREATOR'S DIRECTION: " + 'x'.repeat(600)) && !series.includes('x'.repeat(601)), 'direction is capped')
assert.equal(clipWords('one two three', 2), 'one two...')
assert.equal(clipWords('one two', 5), 'one two')
console.log('shortBrief.check OK')
