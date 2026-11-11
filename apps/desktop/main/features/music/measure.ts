/**
 * What the numbers MEAN: parsing ffmpeg's report into the two values the scorer
 * uses — a track's energy, and the gain that puts it at bed level. Pure string
 * work, so tools/checks/musicAnalysis.check.ts pins it against a captured sample
 * without running ffmpeg.
 */
import { MUSIC } from './music.config'
import { levelGain, parseLoudnorm } from '../../shared/media/loudness'

export interface MusicMeasurements {
  durationSeconds: number | null
  /** EBU R128 integrated loudness. */
  loudnessLufs: number | null
  loudnessRange: number | null
  truePeakDb: number | null
  rmsDb: number | null
  peakDb: number | null
  entropy: number | null
  /** Near-silence at the head, in seconds. 0 when the file starts on sound. */
  leadInSeconds: number
  /** Near-silence at the tail, in seconds. */
  tailSeconds: number
  /** 0-1, see `computeEnergy`. null when the inputs for it are missing. */
  energy: number | null
}

/** `-inf`/`nan`/missing all mean "no measurement" — a silent file reports -inf for RMS. */
function num(raw: string | undefined): number | null {
  if (raw === undefined) return null
  const n = Number.parseFloat(raw)
  return Number.isFinite(n) ? n : null
}

function firstMatch(text: string, re: RegExp): number | null {
  return num(re.exec(text)?.[1])
}

/** silencedetect prints start and end as separate lines; pair them in order. */
interface SilenceInterval {
  start: number
  /** null when the silence ran to the end of the file. */
  end: number | null
}

function parseSilence(text: string): SilenceInterval[] {
  const intervals: SilenceInterval[] = []
  for (const m of text.matchAll(/silence_(start|end): *(-?[\d.]+)/g)) {
    const value = Number.parseFloat(m[2])
    if (!Number.isFinite(value)) continue
    if (m[1] === 'start') intervals.push({ start: value, end: null })
    else if (intervals.length > 0 && intervals[intervals.length - 1].end === null) {
      intervals[intervals.length - 1].end = value
    }
  }
  return intervals
}

/** A head/tail interval lands a hair off zero or the duration; don't demand exactness. */
const EDGE_TOLERANCE = 0.35

/** `durationSeconds` comes from ffprobe: it decides whether a silence reaches the file's end. */
export function parseMusicAnalysis(stderr: string, durationSeconds: number | null): MusicMeasurements {
  const { integratedLufs: loudnessLufs, rangeLu: loudnessRange, truePeakDb } = parseLoudnorm(stderr)

  // `RMS level dB` must be anchored: `RMS peak dB` sits on the next line.
  const rmsDb = firstMatch(stderr, /RMS level dB: *(-?[\d.]+|-?inf|nan)/)
  const peakDb = firstMatch(stderr, /Peak level dB: *(-?[\d.]+|-?inf|nan)/)
  const entropy = firstMatch(stderr, /Entropy: *([\d.]+|nan)/)

  const silences = parseSilence(stderr)
  const head = silences.find((s) => s.start <= EDGE_TOLERANCE)
  const tail = silences.find((s) => s.end === null || (durationSeconds !== null && durationSeconds - s.end <= EDGE_TOLERANCE))

  let leadInSeconds = head ? Math.max(0, (head.end ?? durationSeconds ?? 0) - head.start) : 0
  let tailSeconds = tail && tail !== head && durationSeconds !== null ? Math.max(0, durationSeconds - tail.start) : 0

  // A silent file would otherwise report a lead-in and tail that overlap,
  // leaving the loop a negative region to seam.
  if (durationSeconds !== null && leadInSeconds + tailSeconds >= durationSeconds) {
    leadInSeconds = 0
    tailSeconds = 0
  }

  const measurements: MusicMeasurements = {
    durationSeconds,
    loudnessLufs,
    loudnessRange,
    truePeakDb,
    rmsDb,
    peakDb,
    entropy,
    leadInSeconds,
    tailSeconds,
    energy: null,
  }
  return { ...measurements, energy: computeEnergy(measurements) }
}

/** Maps `value` onto 0-1 across `from`..`to`, clamped. `to` may be below `from` (inverted). */
function normalize(value: number, from: number, to: number): number {
  if (from === to) return 0
  return Math.min(1, Math.max(0, (value - from) / (to - from)))
}

/**
 * "How much is going on", 0-1, to compare against narration's own intensity.
 * Any missing input and there is no honest answer, so it returns null and the
 * scorer falls back to mood alone.
 */
export function computeEnergy(m: Pick<MusicMeasurements, 'loudnessLufs' | 'peakDb' | 'rmsDb' | 'entropy'>): number | null {
  if (m.loudnessLufs === null || m.peakDb === null || m.rmsDb === null || m.entropy === null) return null

  const { loudnessLufs, crestDb, entropy } = MUSIC.energy
  const crest = m.peakDb - m.rmsDb

  const score =
    normalize(m.loudnessLufs, loudnessLufs.from, loudnessLufs.to) * loudnessLufs.weight +
    normalize(crest, crestDb.from, crestDb.to) * crestDb.weight +
    normalize(m.entropy, entropy.from, entropy.to) * entropy.weight

  return Math.min(1, Math.max(0, score))
}

/**
 * The gain that puts this track at bed level: `MIX_LEVELS.below.music` LU under the REFERENCE narration
 * (shared/media/loudness.ts). The render corrects it against the chapter's measured voice. Unmeasured falls back
 * to a guess.
 */
export function bedGain(loudnessLufs: number | null): number {
  const gain = levelGain({ integratedLufs: loudnessLufs, truePeakDb: null }, 'music')
  if (gain === null) return MUSIC.gain.fallback
  return Math.min(MUSIC.gain.max, Math.max(MUSIC.gain.min, gain))
}
