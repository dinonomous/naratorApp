/**
 * Where a track's beats and drops are, from its bass alone. Pure: `analysis.ts` decodes the low end to mono f32
 * with ffmpeg and hands the samples here, so tools/checks/musicBeats.check.ts runs it on a synthetic track.
 *
 * Ported from the shorts prototype (docs/shorts/prototype/v2/analyze.mjs), which read Montagem Alquimia as 109 BPM
 * with drops at 26.02 / 61.00 s. Bass because that is where a drop is felt: the full mix of a modern master is
 * compressed flat, while the kick and sub come and go.
 */
import { MUSIC } from './music.config'

export interface Drop {
  /** Seconds into the file. */
  at: number
  /** How much louder the bass is just after than just before, in dB. */
  riseDb: number
}

export interface BeatAnalysis {
  /** null when the track has no steady pulse to measure. */
  bpm: number | null
  /** Bass onsets in seconds: where a cut lands on the beat. */
  beats: number[]
  /** Strongest first. */
  drops: Drop[]
}

const { frameSeconds, tempo, onset, drop } = MUSIC.beats

/** The bass envelope and the true length of one of its frames. */
interface Envelope {
  values: Float32Array
  /**
   * Seconds per frame, from the hop in whole SAMPLES: at 11025 Hz a "10 ms" hop is 110 samples = 9.977 ms, and
   * counting frames as 10 ms put the prototype's drop times 0.23 % late (140 ms by a minute in).
   */
  frame: number
}

/** Bass RMS per `frameSeconds` hop, over a two-hop window (smooth enough not to see single cycles of a sub). */
export function bassEnvelope(samples: Float32Array, sampleRate: number): Envelope {
  const hop = Math.max(1, Math.round(sampleRate * frameSeconds))
  const n = Math.floor(samples.length / hop)
  const env = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let sum = 0
    let count = 0
    for (let k = i * hop; k < i * hop + hop * 2 && k < samples.length; k++) {
      sum += samples[k] * samples[k]
      count++
    }
    env[i] = Math.sqrt(sum / Math.max(1, count))
  }
  return { values: env, frame: hop / sampleRate }
}

/** How much the bass rose since the previous frame; falls count as nothing. */
function onsetStrength(env: Float32Array): Float32Array {
  const on = new Float32Array(env.length)
  for (let i = 1; i < env.length; i++) on[i] = Math.max(0, env[i] - env[i - 1])
  return on
}

/** Beat period by autocorrelation of the onsets, searched over a plausible tempo range. */
function estimateBpm(on: Float32Array, frame: number): number | null {
  const minLag = Math.round(60 / tempo.maxBpm / frame)
  const maxLag = Math.round(60 / tempo.minBpm / frame)
  let best = 0
  let bestLag = 0
  let zeroLag = 0
  for (let i = 0; i < on.length; i++) zeroLag += on[i] * on[i]
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0
    for (let i = 0; i + lag < on.length; i++) s += on[i] * on[i + lag]
    if (s > best) {
      best = s
      bestLag = lag
    }
  }
  // A pulse repeats: its best lag carries a real share of the signal's own energy. Noise or a held pad doesn't.
  if (bestLag === 0 || zeroLag === 0 || best / zeroLag < tempo.minPeriodicity) return null
  return 60 / (bestLag * frame)
}

/** Local maxima of the onset curve that clear a threshold relative to the track's own strongest hits. */
function pickBeats(on: Float32Array, frame: number, bpm: number | null): number[] {
  const sorted = Array.from(on).sort((a, b) => b - a)
  const strong = sorted[Math.floor(sorted.length * onset.referencePercentile)] ?? 0
  const threshold = strong * onset.thresholdShare
  const neighbourSeconds = bpm === null ? onset.neighbourFallbackSeconds : (60 / bpm) * onset.neighbourBeatShare
  const r = Math.max(1, Math.round(neighbourSeconds / frame))
  const beats: number[] = []
  for (let i = r; i < on.length - r; i++) {
    if (on[i] <= threshold) continue
    let peak = true
    for (let k = i - r; k <= i + r && peak; k++) if (on[k] > on[i]) peak = false
    if (peak) beats.push(round3(i * frame))
  }
  return beats
}

function mean(env: Float32Array, from: number, to: number): number {
  let s = 0
  for (let i = from; i < to; i++) s += env[i]
  return s / Math.max(1, to - from)
}

/**
 * A drop is the bass coming back hard: the mean over the next `afterSeconds` against the mean over the previous
 * `beforeSeconds`. Candidates are local peaks of that ratio, loud enough after to be a real section (not a tick in
 * a quiet intro), at least `minGapSeconds` apart; strongest first.
 */
function findDrops({ values: env, frame }: Envelope): Drop[] {
  const after = Math.round(drop.afterSeconds / frame)
  const before = Math.round(drop.beforeSeconds / frame)
  const gap = Math.round(drop.minGapSeconds / frame)
  let loudest = 0
  for (let i = 0; i + after <= env.length; i++) loudest = Math.max(loudest, mean(env, i, i + after))
  if (loudest === 0) return []

  const ratio = new Float32Array(env.length)
  for (let i = before; i + after <= env.length; i++) {
    const a = mean(env, i, i + after)
    if (a < loudest * drop.minLoudShare) continue
    ratio[i] = a / (mean(env, i - before, i) + 1e-9)
  }

  const candidates: Array<{ i: number; r: number }> = []
  for (let i = 1; i < ratio.length - 1; i++) {
    if (ratio[i] >= drop.minRatio && ratio[i] >= ratio[i - 1] && ratio[i] > ratio[i + 1]) candidates.push({ i, r: ratio[i] })
  }
  candidates.sort((x, y) => y.r - x.r)

  const kept: Array<{ i: number; r: number }> = []
  for (const c of candidates) {
    if (kept.length >= drop.max) break
    if (kept.every((k) => Math.abs(k.i - c.i) >= gap)) kept.push(c)
  }
  return kept.map((k) => ({ at: round3(k.i * frame), riseDb: Math.round(20 * Math.log10(k.r) * 10) / 10 }))
}

export function analyzeBeats(bass: Float32Array, sampleRate: number): BeatAnalysis {
  const env = bassEnvelope(bass, sampleRate)
  const on = onsetStrength(env.values)
  const bpm = estimateBpm(on, env.frame)
  return { bpm: bpm === null ? null : Math.round(bpm * 10) / 10, beats: pickBeats(on, env.frame, bpm), drops: findDrops(env) }
}

/** The stored analysis back as numbers. Unmeasured or unreadable = no beats, no drops. */
export function storedBeats(row: { bpm: number | null; beats: string | null; drops: string | null }): BeatAnalysis {
  const parse = <T>(json: string | null): T[] => {
    try {
      const value: unknown = json ? JSON.parse(json) : []
      return Array.isArray(value) ? (value as T[]) : []
    } catch {
      return []
    }
  }
  return { bpm: row.bpm, beats: parse<number>(row.beats), drops: parse<Drop>(row.drops) }
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}
