/**
 * Pins the subtitle aligner's two pure halves (plan 25): CTC Viterbi finds the exact path through per-frame
 * log-probs, and the tokenizer keeps token -> word bookkeeping honest. A typecheck cannot see an off-by-one frame, a
 * repeated token collapsing without its blank, or a word with no vocab token shifting every later word.
 */
import assert from 'node:assert/strict'
import { ctcAlign } from '../../main/features/subtitles/align/ctc'
import { encodeWords, parseVocab, splitWords, wordTimings } from '../../main/features/subtitles/align/tokenize'

// --- ctc.ts: V = 5 (ids 0-3 real, blank 4). Each frame puts its mass on the given id.
const BLANK = 4
function frames(path: number[], V = 5): Float32Array {
  const lp = new Float32Array(path.length * V).fill(Math.log(0.01))
  path.forEach((id, t) => (lp[t * V + id] = Math.log(0.96)))
  return lp
}

{
  // blank 1 1 blank 2 blank 3 3  ->  tokens 1,2,3 at [1,3) [4,5) [6,8)
  const path = [BLANK, 1, 1, BLANK, 2, BLANK, 3, 3]
  const spans = ctcAlign(frames(path), path.length, 5, [1, 2, 3], BLANK, 0.08)!
  assert.deepEqual(
    spans.map((s) => [s.start, s.end]),
    [
      [1, 3],
      [4, 5],
      [6, 8],
    ],
  )
  assert.ok(Math.abs(spans[0].t0 - 0.08) < 1e-9 && Math.abs(spans[2].t1 - 0.64) < 1e-9)
  assert.ok(spans.every((s) => s.score < 0 && s.score > -0.1))
}
{
  // The same token twice needs a blank between: 2 blank 2.
  const path = [2, BLANK, 2]
  const spans = ctcAlign(frames(path), 3, 5, [2, 2], BLANK, 1)!
  assert.deepEqual(
    spans.map((s) => [s.start, s.end]),
    [
      [0, 1],
      [2, 3],
    ],
  )
  // ...so two frames cannot hold them, while two different tokens fit back to back.
  assert.equal(ctcAlign(frames([2, 2]), 2, 5, [2, 2], BLANK, 1), null)
  assert.deepEqual(
    ctcAlign(frames([1, 2]), 2, 5, [1, 2], BLANK, 1)!.map((s) => [s.start, s.end]),
    [
      [0, 1],
      [1, 2],
    ],
  )
}
{
  // The text decides, not the audio: tokens the audio barely supports still get the best frame each.
  const spans = ctcAlign(frames([BLANK, BLANK, 1, BLANK, BLANK, BLANK]), 6, 5, [3, 1], BLANK, 1)!
  assert.equal(spans.length, 2)
  assert.ok(spans[0].end <= spans[1].start)
}
assert.deepEqual(ctcAlign(new Float32Array(0), 0, 5, [], BLANK, 1), [])
assert.deepEqual(ctcAlign(frames([BLANK, BLANK]), 2, 5, [], BLANK, 1), [])
assert.equal(ctcAlign(new Float32Array(0), 0, 5, [1], BLANK, 1), null)

// --- tokenize.ts: a tiny BPE vocab, scores = -rank like the real one.
const vocab = parseVocab(
  ['<unk>\t0', '▁t\t-0', '▁th\t-1', '▁the\t-2', 'e\t-3', 'h\t-4', 't\t-5', '▁\t-6', 'a\t-7', 'r\t-8', 'n\t-9', '.\t-10', "'\t-11"].join(
    '\n',
  ) + '\n',
)
assert.equal(vocab.blank, 13)
assert.deepEqual(splitWords('Wait… no — the end.\n'), ['Wait…', 'no', '—', 'the', 'end.'])
{
  const enc = encodeWords(vocab, ['the', 'tea.'])
  assert.deepEqual(
    enc.ids.map((i) => vocab.pieces[i]),
    ['▁the', '▁t', 'e', 'a', '.'],
  )
  assert.deepEqual(enc.word, [0, 1, 1, 1, 1])
}
{
  // A word of nothing the vocab knows (digits, emoji) has no token and must not crash or shift the words after it.
  const words = ['the', '1984', '🙂', 'ran']
  const enc = encodeWords(vocab, words)
  assert.deepEqual(enc.word, [0, 3, 3, 3, 3]) // 'the' is one piece, 'ran' is ▁ r a n
  const spans = enc.ids.map((_, k) => ({ start: k, end: k + 1, t0: k, t1: k + 1, score: -0.5 }))
  const wt = wordTimings(vocab, words, enc.word, enc.ids, spans)
  assert.equal(wt.length, 4)
  assert.deepEqual([wt[0].start, wt[0].end], [0, 1])
  assert.equal(wt[1].score, -Infinity)
  assert.deepEqual([wt[1].start, wt[1].end], [1, 1]) // parked at the previous word's end
  assert.equal(wt[2].score, -Infinity)
  assert.deepEqual([wt[3].start, wt[3].end], [1, 5])
}
{
  // A trailing '.' token does not stretch the word's end.
  const enc = encodeWords(vocab, ['tea.'])
  const spans = enc.ids.map((_, k) => ({ start: k, end: k + 1, t0: k, t1: k + 1, score: 0 }))
  const wt = wordTimings(vocab, ['tea.'], enc.word, enc.ids, spans)
  assert.deepEqual([wt[0].start, wt[0].end], [0, 3])
}
assert.deepEqual(encodeWords(vocab, []), { ids: [], word: [] })
console.log('ctcAlign.check: ok')
