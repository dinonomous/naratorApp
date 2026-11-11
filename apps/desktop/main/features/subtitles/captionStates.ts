/**
 * Burned-in caption states for a short (plan 32, S6), pure so tools/checks/shortCaptions.check.ts runs it: words
 * with reel times -> groups of 1-3 words -> one STATE per word (the group on screen with that word lit), then the
 * ffconcat text that plays the states as one overlay stream. Nothing here draws or knows a font.
 */

export interface CaptionWord {
  text: string
  start: number
  end: number
  sentence: number
}

export interface CaptionOptions {
  maxWords: number
  maxChars: number
  gapSeconds: number
  white: string
  yellow: string
  red: string
}

export interface CaptionSpan {
  text: string
  color: string
}

/** One picture: `spans` is the group (caps, with separating spaces), shown from `start` to `end`. */
export interface CaptionState {
  start: number
  end: number
  spans: CaptionSpan[]
}

const BREAK = /[.,!?;:]["')\]]?$/
const bare = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

export function groupCaptionWords(words: readonly CaptionWord[], o: Pick<CaptionOptions, 'maxWords' | 'maxChars'>): CaptionWord[][] {
  const groups: CaptionWord[][] = []
  let cur: CaptionWord[] = []
  const chars = (g: CaptionWord[]) => g.reduce((n, w) => n + w.text.length, g.length - 1)
  for (const w of words) {
    const last = cur.at(-1)
    if (last && (cur.length >= o.maxWords || chars([...cur, w]) > o.maxChars || last.sentence !== w.sentence || BREAK.test(last.text))) {
      groups.push(cur)
      cur = []
    }
    cur.push(w)
  }
  if (cur.length) groups.push(cur)
  return groups
}

/**
 * Every state, in time order. A state runs from its word's start to the next word's start (the reel's last to
 * `reelEnd`); when the silence after the word is longer than `gapSeconds` it ends with the word and the screen is
 * empty until the next one. `red` is per sentence index (the cta has none): the red (emphasis) words stay red even while spoken — a one-word caption is always the lit word, so otherwise its emphasis would never show — and the lit word beats white.
 */
export function captionStates(
  words: readonly CaptionWord[],
  red: ReadonlyMap<number, readonly string[]>,
  reelEnd: number,
  o: CaptionOptions,
): CaptionState[] {
  const states: CaptionState[] = []
  const all = groupCaptionWords(words, o)
  all.forEach((group, gi) => {
    const redSet = new Set((red.get(group[0].sentence) ?? []).map(bare))
    group.forEach((word, wi) => {
      const next = group[wi + 1] ?? all[gi + 1]?.[0]
      const nextStart = next ? next.start : reelEnd
      const end = nextStart - word.end > o.gapSeconds ? word.end : nextStart
      if (end <= word.start) return
      const spans: CaptionSpan[] = []
      group.forEach((w, k) => {
        if (k > 0) spans.push({ text: ' ', color: o.white })
        spans.push({ text: w.text.toUpperCase(), color: redSet.has(bare(w.text)) ? o.red : k === wi ? o.yellow : o.white })
      })
      states.push({ start: word.start, end, spans })
    })
  })
  return states
}

/**
 * The ffconcat list covering [0, total]: a state's picture for its span, `blank` for every stretch between. Times are
 * rounded to the millisecond ONCE and durations are differences of those, so the list never drifts. The demuxer
 * ignores the last `duration`, so the last file is listed twice (ffmpeg docs: "file" after its duration line).
 */
export function captionConcat(states: readonly { start: number; end: number; file: string }[], blank: string, total: number): string {
  const ms = (t: number) => Math.round(t * 1000)
  const quote = (f: string) => `file '${f.replace(/'/g, "'\\''")}'`
  const rows: { file: string; ms: number }[] = []
  let at = 0
  const push = (file: string, to: number) => {
    if (to > at) {
      rows.push({ file, ms: to - at })
      at = to
    }
  }
  for (const s of states) {
    push(blank, ms(s.start))
    push(s.file, ms(s.end))
  }
  push(blank, ms(total))
  if (!rows.length) rows.push({ file: blank, ms: 1 })
  const lines = ['ffconcat version 1.0']
  for (const r of rows) lines.push(quote(r.file), `duration ${(r.ms / 1000).toFixed(3)}`)
  lines.push(quote(rows.at(-1)!.file))
  return lines.join('\n') + '\n'
}
