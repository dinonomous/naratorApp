/**
 * Which music plays under which stretch of a chapter. Narration tags every panel
 * with an emotion and an intensity; three rules turn that into a few long cues:
 *
 *   1. consecutive panels sharing an emotion are ONE run;
 *   2. a run below `minCueSeconds` is absorbed into its longer neighbour —
 *      without it, a chapter alternating moods restarts the bed nine times a
 *      minute, the most obvious way a scored video sounds machine-made;
 *   3. the track whose measured energy is nearest the run's mean intensity wins.
 *
 * Pure (config + measurement maths only), so tools/checks/musicPlan.check.ts exercises
 * it under plain node. Output is plain `audio_layers` rows, so every edit the
 * editor already makes to a sound applies to a bed and the mix needs no music
 * code at all.
 */
import { MUSIC } from './music.config'
import { bedGain } from './measure'

/** A tagged, measured file the scorer may choose from. `null` = unmeasured. */
export interface MusicTrackChoice {
  assetId: string
  emotion: string
  /** Integrated loudness; the cue's gain is derived from it. */
  loudnessLufs: number | null
  /** 0-1, compared against a run's mean intensity. */
  energy: number | null
  duration: number | null
  /** Near-silence at the head (where a cue starts) and the tail (where a loop seams). */
  leadInSeconds: number
  tailSeconds: number
}

/** What the scorer needs from a planned clip. */
export interface MusicClip {
  start: number
  duration: number
  emotion: string
  /** 0-1 from the narration tag. Used to match a track's energy. */
  intensity: number
}

/** A stretch of chapter that wants one piece of music. */
export interface ScoredRun {
  index: number
  emotion: string
  start: number
  length: number
  /** Mean panel intensity across the run, weighted by screen time. */
  intensity: number
}

/** One placed bed, ready to become an `audio_layers` row. */
export interface MusicCue {
  assetId: string
  /** The mood it was chosen for — stored on the row, shown in the editor. */
  emotion: string
  start: number
  length: number
  /** In-point, past the file's lead-in. */
  offset: number
  loopSeconds: number | null
  gain: number
  fade: number
}

/**
 * How a run gets its track. The whole run list goes in, one choice per run comes
 * out — not a per-run callback, because the implementation this exists for is a
 * single model call that sees the chapter's whole arc. Swapping it changes
 * nothing about placement, crop, loop, gain or fade.
 */
export type ChooseTracks = (
  runs: ScoredRun[],
  library: MusicTrackChoice[],
) => Array<MusicTrackChoice | null>

export interface MusicOptions {
  minCueSeconds?: number
  choose?: ChooseTracks
}

/** When a run's mood has no track: every library has a neutral one. Silence is the last resort. */
const FALLBACK_EMOTION = 'neutral'

/** An unmeasured track loses a close call; one that can't cover the run loses harder. */
const UNKNOWN_ENERGY_COST = 0.35
const LOOP_COST = 0.1
const TOO_SHORT_COST = 0.3

/** Seconds of the file that are actually music. */
export function playableSeconds(track: MusicTrackChoice): number | null {
  if (track.duration === null) return null
  return Math.max(0, track.duration - track.leadInSeconds - track.tailSeconds)
}

interface Run {
  emotion: string
  start: number
  end: number
  /** intensity x duration, so the mean stays weighted by screen time through merges. */
  weighted: number
}

const runLength = (run: Run) => run.end - run.start

/** Consecutive clips sharing an emotion, as spans. */
function toRuns(clips: MusicClip[]): Run[] {
  const runs: Run[] = []
  for (const clip of clips) {
    const last = runs[runs.length - 1]
    const weighted = clip.intensity * clip.duration
    if (last && last.emotion === clip.emotion) {
      last.end = clip.start + clip.duration
      last.weighted += weighted
    } else {
      runs.push({ emotion: clip.emotion, start: clip.start, end: clip.start + clip.duration, weighted })
    }
  }
  return runs
}

/**
 * Absorbs every run below `min` into its longer neighbour, shortest first so the
 * result doesn't depend which end you start from. The absorber keeps its own
 * emotion: a flash of humour inside a minute of tension is a beat, not a score.
 */
function mergeShortRuns(runs: Run[], min: number): Run[] {
  const merged = runs.map((r) => ({ ...r }))
  while (merged.length > 1) {
    let shortest = -1
    for (let i = 0; i < merged.length; i++) {
      if (runLength(merged[i]) >= min) continue
      if (shortest === -1 || runLength(merged[i]) < runLength(merged[shortest])) shortest = i
    }
    if (shortest === -1) break

    const prev = merged[shortest - 1]
    const next = merged[shortest + 1]
    const target = !prev
      ? shortest + 1
      : !next
        ? shortest - 1
        : runLength(prev) >= runLength(next)
          ? shortest - 1
          : shortest + 1
    merged[target].start = Math.min(merged[target].start, merged[shortest].start)
    merged[target].end = Math.max(merged[target].end, merged[shortest].end)
    merged[target].weighted += merged[shortest].weighted
    merged.splice(shortest, 1)
  }
  return merged
}

/**
 * Mood first, then nearest energy, then least recently used. Energy against
 * intensity is why the analysis exists — both are 0-1 on the same axis. The
 * recency tie-break keeps several equal tracks in rotation.
 */
export const chooseByRules: ChooseTracks = (runs, library) => {
  const byEmotion = new Map<string, MusicTrackChoice[]>()
  for (const track of library) {
    const list = byEmotion.get(track.emotion)
    if (list) list.push(track)
    else byEmotion.set(track.emotion, [track])
  }

  const lastUsed = new Map<string, number>()

  return runs.map((run) => {
    const pool = byEmotion.get(run.emotion) ?? byEmotion.get(FALLBACK_EMOTION)
    if (!pool || pool.length === 0) return null

    let best: MusicTrackChoice | null = null
    let bestCost = Infinity
    let bestUsed = Infinity

    for (const candidate of pool) {
      const playable = playableSeconds(candidate)
      const energyCost =
        candidate.energy === null ? UNKNOWN_ENERGY_COST : Math.abs(candidate.energy - run.intensity)
      const fitCost =
        playable === null || playable >= run.length
          ? 0
          : playable >= MUSIC.loop.minRegionSeconds
            ? LOOP_COST
            : TOO_SHORT_COST
      const cost = energyCost + fitCost
      const used = lastUsed.get(candidate.assetId) ?? -1

      if (cost < bestCost - 1e-9 || (Math.abs(cost - bestCost) <= 1e-9 && used < bestUsed)) {
        best = candidate
        bestCost = cost
        bestUsed = used
      }
    }

    if (best) lastUsed.set(best.assetId, run.index)
    return best
  })
}

export function planMusic(
  clips: MusicClip[],
  tracks: MusicTrackChoice[],
  options: MusicOptions = {},
): MusicCue[] {
  const minCueSeconds = options.minCueSeconds ?? MUSIC.minCueSeconds
  const choose = options.choose ?? chooseByRules
  if (clips.length === 0 || tracks.length === 0) return []

  const merged = mergeShortRuns(toRuns(clips), minCueSeconds)
  const runs: ScoredRun[] = merged.map((run, index) => ({
    index,
    emotion: run.emotion,
    start: run.start,
    length: runLength(run),
    intensity: runLength(run) > 0 ? Math.min(1, Math.max(0, run.weighted / runLength(run))) : 0,
  }))

  // Adjacent runs on the SAME file are one cue — restarting a track mid-phrase
  // is exactly the seam a listener hears.
  const assigned = choose(runs, tracks)
  const spans: Array<{ run: ScoredRun; end: number; track: MusicTrackChoice }> = []
  runs.forEach((run, i) => {
    const track = assigned[i]
    if (!track) return
    const last = spans[spans.length - 1]
    if (last && last.track.assetId === track.assetId && Math.abs(last.end - run.start) < 1e-6) {
      last.end = run.start + run.length
      return
    }
    spans.push({ run, end: run.start + run.length, track })
  })

  return spans
    .map(({ run, end, track }) => {
      const wanted = end - run.start
      const playable = playableSeconds(track)

      let length = wanted
      let loopSeconds: number | null = null
      if (playable !== null && playable < wanted) {
        // Enough music to repeat without stuttering, or the bed just ends early.
        if (playable >= MUSIC.loop.minRegionSeconds) loopSeconds = playable
        else length = playable
      }

      return {
        assetId: track.assetId,
        emotion: run.emotion,
        start: run.start,
        length,
        offset: track.leadInSeconds,
        loopSeconds,
        gain: bedGain(track.loudnessLufs),
        fade: Math.min(MUSIC.fadeSeconds, length / 3),
      }
    })
    .filter((cue) => cue.length > 0)
}
