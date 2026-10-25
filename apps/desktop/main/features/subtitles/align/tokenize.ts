import type { TokenSpan } from './ctc'
import type { WordTiming } from './types'

/**
 * Text <-> the aligner's tokens. The model (parakeet-tdt_ctc-110m) is cased, reads punctuation, and uses a
 * 1024-piece SentencePiece BPE vocab; the blank is the id after the last piece. Import-free (tools/checks run it).
 */
export interface Vocab {
  pieces: string[]
  ids: Map<string, number>
  /** BPE merge priority: higher merges first. */
  scores: number[]
  blank: number
}

/** vocab.txt as the sentencepiece export writes it: `piece<TAB>score` per line, the line number is the id. */
export function parseVocab(txt: string): Vocab {
  const lines = txt.split('\n').filter((l) => l.length > 0)
  const pieces: string[] = []
  const scores: number[] = []
  for (const l of lines) {
    const [p, s] = l.split('\t')
    pieces.push(p)
    scores.push(Number(s))
  }
  // <unk> never takes part in a merge or an alignment.
  return { pieces, ids: new Map(pieces.map((p, i) => [p, i])), scores, blank: pieces.length }
}

/** The ONE word splitter: whitespace, and after a dash or ellipsis (TTS pauses there, so they are two words). */
export function splitWords(text: string): string[] {
  return text
    .split(/(?<=[—–…])|\s+/)
    .map((w) => w.trim())
    .filter(Boolean)
}

const MARK = '▁'

/** What the model can read of one word: curly quotes straightened, anything the vocab lacks dropped. */
function normalizeWord(vocab: Vocab, word: string): string[] {
  return [...word.replace(/[‘’]/g, "'")].filter((c) => vocab.ids.has(c) && c !== '<unk>')
}

/** SentencePiece BPE for one word: merge the adjacent pair whose joined piece scores highest, leftmost first. */
function bpe(vocab: Vocab, chars: string[]): number[] {
  const sym = [MARK, ...chars]
  for (;;) {
    let best = -1
    let bestScore = -Infinity
    for (let i = 0; i + 1 < sym.length; i++) {
      const id = vocab.ids.get(sym[i] + sym[i + 1])
      if (id !== undefined && id !== 0 && vocab.scores[id] > bestScore) ((best = i), (bestScore = vocab.scores[id]))
    }
    if (best < 0) break
    sym.splice(best, 2, sym[best] + sym[best + 1])
  }
  return sym.map((s) => vocab.ids.get(s)).filter((id): id is number => id !== undefined)
}

/**
 * Every word's tokens, flattened. `word[i]` is the index of the word token i belongs to. A word the vocab cannot
 * spell at all (an emoji, a lone quote) has no tokens and is simply absent from `word`. Punctuation is kept: leaving
 * it out changed 0 of 1360 word times (stage 0).
 */
export function encodeWords(vocab: Vocab, words: string[]): { ids: number[]; word: number[] } {
  const ids: number[] = []
  const word: number[] = []
  words.forEach((w, wi) => {
    let chars = normalizeWord(vocab, w)
    if (chars.length === 0) return
    for (const id of bpe(vocab, chars)) (ids.push(id), word.push(wi))
  })
  return { ids, word }
}

/**
 * Token spans -> word times. A word runs from its first token's frame to the end of its last token that is not
 * bare punctuation. A word with no token (see encodeWords) sits at the previous word's end with score -Infinity.
 */
export function wordTimings(vocab: Vocab, words: string[], tokenWord: number[], ids: number[], spans: TokenSpan[]): WordTiming[] {
  const out: WordTiming[] = []
  let at = 0
  let i = 0
  words.forEach((word, wi) => {
    const from = i
    while (i < tokenWord.length && tokenWord[i] === wi) i++
    if (i === from) return out.push({ word, start: at, end: at, score: -Infinity })
    let lastIdx = i - 1
    while (lastIdx > from && !/[a-z0-9]/i.test(vocab.pieces[ids[lastIdx]])) lastIdx--
    let sum = 0
    for (let k = from; k < i; k++) sum += spans[k].score
    at = spans[lastIdx].t1
    out.push({ word, start: spans[from].t0, end: at, score: sum / (i - from) })
  })
  return out
}
