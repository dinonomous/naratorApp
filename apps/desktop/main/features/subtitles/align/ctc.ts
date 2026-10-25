/**
 * CTC forced alignment: the best path through the model's per-frame log-probabilities that spells exactly the
 * known tokens (blanks allowed between and around them). Pure and import-free, so tools/checks and the evals run it
 * bare. The standard lattice: states are the tokens with a blank before, between and after (2L+1).
 */
export interface TokenSpan {
  /** Frames [start, end) on which the path emits this token (a CTC model is peaky, so often one frame). */
  start: number
  end: number
  /** The same in seconds (frame * frameSec). */
  t0: number
  t1: number
  /** Mean log-probability of the token over its frames. */
  score: number
}

/**
 * @param logProbs row-major [T x V] log-probabilities (already log-softmaxed)
 * @param tokens   the known text as vocab ids (none may equal `blank`)
 * @returns one span per token, [] for no tokens, or null when the audio is too short to hold them
 */
export function ctcAlign(
  logProbs: Float32Array,
  T: number,
  V: number,
  tokens: number[],
  blank: number,
  frameSec: number,
): TokenSpan[] | null {
  const L = tokens.length
  if (L === 0) return []
  const S = 2 * L + 1
  const lab = (s: number) => (s % 2 === 0 ? blank : tokens[(s - 1) >> 1])
  if (T < L) return null

  // back[t*S+s]: how many states s came from (0 stay, 1 one back, 2 two back: skipping a blank between different tokens).
  const back = new Uint8Array(T * S)
  let prev = new Float64Array(S).fill(-Infinity)
  let cur = new Float64Array(S)
  prev[0] = logProbs[blank]
  prev[1] = logProbs[tokens[0]]
  for (let t = 1; t < T; t++) {
    const row = t * V
    for (let s = 0; s < S; s++) {
      const l = lab(s)
      let best = prev[s]
      let from = 0
      if (s >= 1 && prev[s - 1] > best) ((best = prev[s - 1]), (from = 1))
      if (s >= 2 && l !== blank && l !== lab(s - 2) && prev[s - 2] > best) ((best = prev[s - 2]), (from = 2))
      cur[s] = best + logProbs[row + l]
      back[t * S + s] = from
    }
    ;[prev, cur] = [cur, prev]
  }

  let s = S >= 2 && prev[S - 2] > prev[S - 1] ? S - 2 : S - 1
  if (prev[s] === -Infinity) return null
  const first = new Array<number>(L)
  const last = new Array<number>(L)
  const sum = new Array<number>(L).fill(0)
  for (let t = T - 1; t >= 0; t--) {
    if (s % 2 === 1) {
      const j = (s - 1) >> 1
      if (last[j] === undefined) last[j] = t + 1
      first[j] = t
      sum[j] += logProbs[t * V + tokens[j]]
    }
    s -= back[t * S + s]
  }
  return tokens.map((_, j) => ({
    start: first[j],
    end: last[j],
    t0: first[j] * frameSec,
    t1: last[j] * frameSec,
    score: sum[j] / (last[j] - first[j]),
  }))
}
