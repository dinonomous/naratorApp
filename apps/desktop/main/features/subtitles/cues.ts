import { expandForSpeech } from '../../shared/language/text'
import type { LanguageSpec } from '../../shared/language/types'
import { splitWords } from './align/tokenize'
import { CUES } from './subtitles.config'

/**
 * Subtitle cues for ONE panel (plan 25 stage 6): short, balanced, timed from the stored word timings. Pure and
 * import-light on purpose (tools/checks/cues.check.ts runs it): the caller passes the cleaned narration and the
 * panel's speech window, so no cue can cross a panel. Every number comes from the LanguageSpec (`subtitle`,
 * `clauseBreak`, `noBreakAfter`) or CUES in subtitles.config.ts; nothing here knows a language.
 */

export interface Cue {
  start: number
  end: number
  text: string
}

/** One entry of `audio_results.word_timings` as stored: a word with no token has score null and no real time. */
export interface StoredWord {
  word?: string
  start: number
  end: number
  score: number | null
}

export function parseWordTimings(json: string | null | undefined): StoredWord[] | null {
  if (!json) return null
  try {
    const v: unknown = JSON.parse(json)
    const ok = Array.isArray(v) && v.every((w) => w && Number.isFinite(w.start) && Number.isFinite(w.end))
    return ok ? (v as StoredWord[]) : null
  } catch (err) {
    console.warn('[subtitles] unreadable word_timings, estimating this panel:', (err as Error).message)
    return null
  }
}

interface Span {
  start: number
  end: number
}

/** Seconds for each word. Words the aligner could not time take the gap between their timed neighbours, by characters. */
function wordSpans(words: string[], text: string, timings: StoredWord[] | null, win: Span, lang: LanguageSpec) {
  const spoken = splitWords(expandForSpeech(text, lang))
  // Spoken words map one for one onto the displayed ones; anything else (re-narrated since voicing) is not trusted.
  const aligned = timings && timings.length === words.length && timings.every((t, i) => t.word === undefined || t.word === spoken[i])
  const clamp = (x: number) => Math.min(win.end, Math.max(win.start, x))
  const slots: (Span | null)[] = words.map((_, i) => {
    const t = aligned ? timings[i] : null
    return t && t.score !== null ? { start: clamp(win.start + t.start), end: clamp(win.start + t.end) } : null
  })
  const estimated = slots.every((s) => s === null)

  for (let i = 0; i < slots.length;) {
    if (slots[i]) {
      i++
      continue
    }
    let j = i
    while (j < slots.length && !slots[j]) j++
    const lo = i > 0 ? slots[i - 1]!.end : win.start
    const hi = Math.max(lo, j < slots.length ? slots[j]!.start : win.end)
    const total = words.slice(i, j).reduce((n, w) => n + w.length, 0)
    let at = lo
    for (let k = i; k < j; k++) {
      const next = at + ((hi - lo) * words[k].length) / total
      slots[k] = { start: at, end: next }
      at = next
    }
    i = j
  }
  // Monotone: a noisy aligner must never send a cue backwards.
  let prev = win.start
  return {
    spans: slots.map((s) => {
      const start = Math.max(prev, s!.start)
      prev = start
      return { start, end: Math.max(start, s!.end) }
    }),
    estimated,
  }
}

const esc = (chars: string) => chars.replace(/[\\\]^-]/g, '\\$&')
const bare = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '')
const isCap = (w: string) => /^[^\p{L}\p{N}]*\p{Lu}/u.test(w)

/** Cues for one panel. `text` is the cleaned narration; `timings` are relative to the start of the panel's audio. */
export function panelCues(
  input: { text: string; start: number; end: number; timings: StoredWord[] | null },
  lang: LanguageSpec,
): { cues: Cue[]; estimated: boolean } {
  const words = splitWords(input.text)
  if (words.length === 0) return { cues: [], estimated: false }
  const { lineChars, lines, maxSeconds } = lang.subtitle
  const win = { start: input.start, end: input.end }
  const { spans, estimated } = wordSpans(words, input.text, input.timings, win, lang)

  const abbreviations = new Set(Object.keys(lang.speechExpansions))
  const phraseEnd = new RegExp(`[${esc(lang.sentenceEnd + lang.clauseBreak.punctuation)}][\\p{Pe}\\p{Pf}"']*$|[—–…]$`, 'u')
  const endsPhrase = (w: string) => phraseEnd.test(w) && !abbreviations.has(w)
  const noBreakAfter = new Set(lang.noBreakAfter)
  const clauseBefore = new Set(lang.clauseBreak.before)

  // A cut between words i-1 and i that reads badly: after an article/preposition, or through a name.
  const badBreak = (i: number) => noBreakAfter.has(bare(words[i - 1])) || (isCap(words[i - 1]) && isCap(words[i]))
  const joined = (a: number, b: number) => words.slice(a, b).join(' ')

  /** Balanced lines for words [a,b): fewest lines that fit, squares of lengths minimised, bad breaks avoided. */
  const wrap = (a: number, b: number): string[] | null => {
    const n = b - a
    const len = (x: number, y: number) => joined(a + x, a + y).length
    const breakCost = (i: number) =>
      badBreak(a + i) ? CUES.badBreakCost : endsPhrase(words[a + i - 1]) || clauseBefore.has(bare(words[a + i])) ? -CUES.goodBreakBonus : 0
    for (let m = 1; m <= lines && m <= n; m++) {
      // best[k][i]: cheapest way to set the first i words on k lines.
      const best = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(Infinity))
      const from = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
      best[0][0] = 0
      for (let k = 1; k <= m; k++)
        for (let i = k; i <= n; i++)
          for (let j = k - 1; j < i; j++) {
            const l = len(j, i)
            if (l > lineChars || best[k - 1][j] === Infinity) continue
            const c = best[k - 1][j] + (j > 0 ? breakCost(j) : 0) + l * l
            if (c < best[k][i]) ((best[k][i] = c), (from[k][i] = j))
          }
      // A wrap that needs a bad break is no wrap: the caller splits the phrase somewhere better instead.
      if (best[m][n] >= CUES.badBreakCost) continue
      const out: string[] = []
      for (let k = m, i = n; k > 0; i = from[k][i], k--) out.unshift(joined(a + from[k][i], a + i))
      return out
    }
    return null
  }
  const fits = (a: number, b: number) => spans[b - 1].end - spans[a].start <= maxSeconds + 1e-6 && wrap(a, b) !== null

  // Phrases: cut after sentence/clause punctuation (not after "Mr."), then any too long alone is halved by characters.
  const pieces: [number, number][] = []
  const split = (a: number, b: number): void => {
    if (b - a < 2 || fits(a, b)) return void pieces.push([a, b])
    const all = Array.from({ length: b - a - 1 }, (_, k) => a + 1 + k)
    const good = all.filter((i) => !badBreak(i))
    const half = joined(a, b).length / 2
    const cost = (i: number) => Math.abs(joined(a, i).length - half) - (clauseBefore.has(bare(words[i])) ? CUES.clauseBonusChars : 0)
    const at = (good.length ? good : all).reduce((x, y) => (cost(y) < cost(x) ? y : x))
    split(a, at)
    split(at, b)
  }
  for (let a = 0, i = 0; i < words.length; i++) {
    if (i === words.length - 1 || endsPhrase(words[i])) {
      split(a, i + 1)
      a = i + 1
    }
  }

  // Pack neighbours while the cue still fits, and only when each side fits on a line of its own: otherwise the wrap
  // has to break inside a phrase ("…take each / other out of the sky. Cayenne goes first,").
  const runs: [number, number][] = []
  for (const p of pieces) {
    const last = runs[runs.length - 1]
    if (last && joined(...last).length <= lineChars && joined(...p).length <= lineChars && fits(last[0], p[1])) last[1] = p[1]
    else runs.push([...p])
  }

  // A cue lasts until the next one starts (no flicker); the panel's last runs to the end of its speech. Never longer than the
  // panel, so minSeconds can only fail when the next cue or the panel end forbids it.
  const cues = runs.map(([a, b], k) => ({
    start: spans[a].start,
    end: k + 1 < runs.length ? spans[runs[k + 1][0]].start : win.end,
    text: (wrap(a, b) ?? [joined(a, b)]).join('\n'),
  }))
  return { cues, estimated }
}
