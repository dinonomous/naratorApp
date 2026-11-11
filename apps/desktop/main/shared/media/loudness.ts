/**
 * How loud things are, and the gain that sets each one against the narration. Every source is MEASURED (EBU R128
 * integrated loudness, what a listener hears; a peak in dB says nothing about that) and placed a fixed number of LU
 * below the voice, so a track mastered hot (-7.5 LUFS) and a quiet one (-26) end up at the same distance from it.
 *
 * Shared because music (bed levels), video (the chapter mix) and shorts (the reel mix + master) all level audio.
 * Everything but `measureLoudness` is pure: tools/checks/loudness.check.ts pins it without running ffmpeg.
 */
import { runFfmpegCapture } from './ffmpeg'

export interface Loudness {
  /** Integrated loudness, LUFS. null = not measured (or silence: ffmpeg reports -inf). */
  integratedLufs: number | null
  /** True peak, dBTP. */
  truePeakDb: number | null
  /** Loudness range, LU. */
  rangeLu: number | null
  /** loudnorm's gating threshold; the second (applying) pass needs it back. */
  thresholdLufs: number | null
}

/** What sits under the narration, and how far under. */
export type MixRole = 'music' | 'sfx' | 'short-music'

export const MIX_LEVELS = {
  /**
   * The narration's level when it hasn't been measured. Measured, not assumed: five Kokoro chapter videos read
   * -20.3 to -21.3 LUFS (2026-11-10). The old -16 guess put every bed 5 LU closer to the voice than intended.
   */
  voiceReferenceLufs: -21,
  /** LU below the voice. A bed is felt, not followed; a hit is heard but never covers a word. */
  below: {
    music: 14,
    sfx: 6,
    // A short's music is a foreground track, not a bed. Derived from the approved v5 reel: gain 0.12 on a -5.99 LUFS
    // track = -24.4 LUFS under a ~-21.4 LUFS voice, 3 LU below it before the duck pulls it down further.
    'short-music': 3,
  } satisfies Record<MixRole, number>,
  /** No source is turned up past this true peak: boosting a quiet file must not clip it. */
  ceilingDbtp: -1,
  /** What a finished video is mastered to: YouTube's own reference (it turns louder down, never quieter up). Shorts use it too. */
  master: { lufs: -14, truePeakDb: -1.5 },
} as const

/** The loudnorm filter that only measures (pass one). Pass-through, so it can share a pass with other analysis. */
export const MEASURE_FILTER = 'loudnorm=print_format=json'

/** `-inf`, `nan` or a missing key all mean "no number". */
function field(stderr: string, key: string): number | null {
  const raw = new RegExp(`"${key}"\\s*:\\s*"(-?[\\d.a-z-]+)"`).exec(stderr)?.[1]
  const n = raw === undefined ? NaN : Number.parseFloat(raw)
  return Number.isFinite(n) ? n : null
}

/** Reads loudnorm's json report. It prints ONE blob; ebur128 would log a line every 100 ms to find the same four. */
export function parseLoudnorm(stderr: string): Loudness {
  return {
    integratedLufs: field(stderr, 'input_i'),
    truePeakDb: field(stderr, 'input_tp'),
    rangeLu: field(stderr, 'input_lra'),
    thresholdLufs: field(stderr, 'input_thresh'),
  }
}

/** One decode of the file's audio. */
export async function measureLoudness(filePath: string, signal?: AbortSignal): Promise<Loudness> {
  const stderr = await runFfmpegCapture(['-hide_banner', '-nostats', '-i', filePath, '-vn', '-af', MEASURE_FILTER, '-f', 'null', '-'], {
    signal,
  })
  return parseLoudnorm(stderr)
}

const dbToGain = (db: number): number => 10 ** (db / 20)

/**
 * The linear gain that puts `source` its role's LU below the voice. null when the source has no measurement (the
 * caller decides its fallback). A boost is capped so the source's true peak stays under the ceiling; a cut never is.
 */
export function levelGain(
  source: Pick<Loudness, 'integratedLufs' | 'truePeakDb'>,
  role: MixRole,
  voiceLufs: number = MIX_LEVELS.voiceReferenceLufs,
): number | null {
  if (source.integratedLufs === null) return null
  let db = voiceLufs - MIX_LEVELS.below[role] - source.integratedLufs
  if (db > 0 && source.truePeakDb !== null) db = Math.min(db, Math.max(0, MIX_LEVELS.ceilingDbtp - source.truePeakDb))
  return dbToGain(db)
}

/**
 * How much to scale gains set against the REFERENCE voice once the real voice is measured: a bed levelled for a
 * -21 LUFS narration plays 3 dB quieter under one that measured -24. 1 when the voice wasn't measured.
 */
export function voiceCorrection(voice: Pick<Loudness, 'integratedLufs'>): number {
  return voice.integratedLufs === null ? 1 : dbToGain(voice.integratedLufs - MIX_LEVELS.voiceReferenceLufs)
}

/** The fixed gain (dB) a master takes when loudnorm would fall back to dynamic mode (see masterFilter); null = loudnorm does it. */
export function limiterGainDb(measured: Loudness, target: { lufs: number; truePeakDb: number }): number | null {
  if (measured.integratedLufs === null || measured.truePeakDb === null) return null
  const gainDb = target.lufs - measured.integratedLufs
  return measured.truePeakDb + gainDb > target.truePeakDb ? gainDb : null
}

export const limiterFilter = (gainDb: number): string => `volume=${gainDb.toFixed(2)}dB,${MASTER_LIMITER}`

/** How far a limited master may sit from its target before it is worth a second pass (LU). */
const LIMITER_TOLERANCE_LU = 0.3

/**
 * The limiter shaves the peaks the gain pushed over, which costs ~0.9 LU of loudness. Given the gain that was used and
 * what the result measured, the gain for ONE correction pass (applied to the original again), or null when it is
 * already within tolerance (or unmeasurable).
 */
export function correctedGainDb(firstGainDb: number, measuredAfter: Pick<Loudness, 'integratedLufs'>, targetLufs: number): number | null {
  if (measuredAfter.integratedLufs === null) return null
  const residual = targetLufs - measuredAfter.integratedLufs
  return Math.abs(residual) > LIMITER_TOLERANCE_LU ? firstGainDb + residual : null
}

/**
 * Pass two of a two-pass master: ONE fixed gain to the target from pass one's numbers (`linear=true`). One-pass
 * loudnorm rides the gain through the file and audibly pumps; given the measurement it doesn't need to. When the
 * gain would push the true peak over `truePeakDb`, ffmpeg falls back to dynamic mode on its own; that only happens
 * to a file whose peaks are far above its loudness.
 */
export function masterFilter(measured: Loudness, target: { lufs: number; truePeakDb: number }): string {
  // A boost that would carry the true peak past the target makes loudnorm drop to dynamic mode and miss the loudness
  // (a -21 LUFS voice with peaks near -2 dBTP landed at -15). A fixed gain reaches the loudness exactly; the limiter
  // catches the peaks it pushes over.
  const gainDb = limiterGainDb(measured, target)
  if (gainDb !== null) return limiterFilter(gainDb)
  const parts = [`I=${target.lufs}`, `TP=${target.truePeakDb}`, 'LRA=20']
  if (measured.integratedLufs !== null && measured.truePeakDb !== null && measured.rangeLu !== null && measured.thresholdLufs !== null) {
    parts.push(
      `measured_I=${measured.integratedLufs}`,
      `measured_TP=${measured.truePeakDb}`,
      `measured_LRA=${measured.rangeLu}`,
      `measured_thresh=${measured.thresholdLufs}`,
      'linear=true',
    )
  }
  return `loudnorm=${parts.join(':')}`
}

/** Stored videos within this many LU of the master target are used as they are. */
const MASTER_TOLERANCE_LU = 1

/** Whether a video's audio is far enough from the master target to re-master. Unmeasurable (silence) is left alone. */
export function needsMastering(measured: Pick<Loudness, 'integratedLufs'>): boolean {
  return measured.integratedLufs !== null && Math.abs(measured.integratedLufs - MIX_LEVELS.master.lufs) > MASTER_TOLERANCE_LU
}

/** Sample-peak limiter for a boost: alimiter ignores inter-sample peaks, so it sits 0.5 dB under the true-peak target. */
export const MASTER_LIMITER = `alimiter=limit=${(10 ** ((MIX_LEVELS.master.truePeakDb - 0.5) / 20)).toFixed(4)}:level=disabled`

/**
 * An ffmpeg `volume` expression of `t` (seconds) giving each consecutive segment its own linear gain: nested
 * `if(lt(t,end),g,…)`, the last segment being the fall-through. '1' when nothing needs a gain.
 */
export function segmentGainExpr(segments: { seconds: number; gainDb: number }[]): string {
  if (segments.every((s) => s.gainDb === 0)) return '1'
  const gains = segments.map((s) => dbToGain(s.gainDb).toFixed(4))
  let end = 0
  const ends = segments.slice(0, -1).map((s) => (end += s.seconds).toFixed(3))
  return ends.reduceRight((rest, e, i) => `if(lt(t,${e}),${gains[i]},${rest})`, gains[gains.length - 1])
}
