/**
 * Script + word times (+ the music's beats) -> the shot list with seconds (plan 32, S4). Pure, so
 * tools/checks/shortTimeline.check.ts runs it on fixture word times.
 *
 * Three steps, each its own function so S5 can call them in turn:
 *   voiceText      the ONE text the voice speaks and the timeline indexes (sentences, then the cta)
 *   mapScriptWords script word -> {start, end}, from the aligner's word list
 *   buildTimeline  silence splices, the shots, and the music offset
 */
import { SHORTS } from './shorts.config'
import type { VideoEffect } from '../video/effects'
import type { ShortScript } from './script'

const { timeline: T } = SHORTS

export interface Span {
  start: number
  end: number
}

/** What the aligner returns per word. `score` not finite (or null, once stored as JSON) = the model had no token for it. */
export interface AlignedWord extends Span {
  score: number | null
}

const splitWords = (text: string) => text.split(/\s+/).filter(Boolean)

/**
 * What the voice speaks: every sentence then the cta, one text. `words` is its `split(/\s+/)`, the same split
 * `atWord` is counted in, so a global word index is `sentenceFirst[i] + atWord`.
 */
export function voiceText(script: Pick<ShortScript, 'sentences' | 'cta'>): {
  text: string
  words: string[]
  sentenceFirst: number[]
  ctaFirst: number
} {
  const parts = [...script.sentences.map((s) => s.text), script.cta].filter((t) => t.trim())
  const words = splitWords(parts.join(' '))
  const sentenceFirst: number[] = []
  let at = 0
  for (const s of script.sentences) {
    sentenceFirst.push(at)
    at += splitWords(s.text).length
  }
  return { text: parts.join(' '), words, sentenceFirst, ctaFirst: at }
}

/**
 * Each script word's span in the voiced audio. The aligner times `splitWords(spokenText(text))`, not the script's
 * words: a word can become several (a dash or ellipsis splits it), none (stripped markup) or stay one ("10", "Mr."
 * keep their count), and a word the model could not spell comes back untimed. `spokenCount(word)` says how many
 * aligned words a script word becomes (the caller passes the real transform); a word spanning several takes the
 * span of all of them; an untimed one is spread between its timed neighbours. If the counts do not add up to the
 * aligned list (markup running across words) or there is no alignment, words share `voiceSeconds` by length.
 */
export function mapScriptWords(
  words: readonly string[],
  spokenCount: (word: string) => number,
  aligned: readonly AlignedWord[] | null,
  voiceSeconds: number,
): Span[] {
  const counts = words.map(spokenCount)
  if (!aligned || counts.reduce((a, b) => a + b, 0) !== aligned.length) return shareByLength(words, voiceSeconds)

  const start = aligned.map((w) => w.start)
  const end = aligned.map((w) => w.end)
  for (let i = 0; i < aligned.length;) {
    if (Number.isFinite(aligned[i].score)) {
      i++
      continue
    }
    let j = i
    while (j < aligned.length && !Number.isFinite(aligned[j].score)) j++
    const from = i > 0 ? end[i - 1] : 0
    const to = j < aligned.length ? start[j] : Math.max(from, voiceSeconds)
    for (let k = i; k < j; k++) {
      start[k] = from + ((to - from) * (k - i)) / (j - i)
      end[k] = from + ((to - from) * (k - i + 1)) / (j - i)
    }
    i = j
  }

  const spans: Span[] = []
  let at = 0
  for (const count of counts) {
    if (count === 0) {
      const t = at > 0 ? end[at - 1] : 0
      spans.push({ start: t, end: t })
    } else spans.push({ start: start[at], end: end[at + count - 1] })
    at += count
  }
  return spans
}

function shareByLength(words: readonly string[], seconds: number): Span[] {
  const weights = words.map((w) => Math.max(1, w.length))
  const total = weights.reduce((a, b) => a + b, 0)
  let t = 0
  return weights.map((w) => {
    const span = { start: (t / total) * seconds, end: ((t + w) / total) * seconds }
    t += w
    return span
  })
}

export interface Splice {
  /** Where in the ORIGINAL voice (s) the silence goes. */
  at: number
  seconds: number
}

/** The voice with each silence inserted at its `at`. Pure; S5 splices the real samples with it. */
export function spliceSilence(samples: Float32Array, sampleRate: number, splices: readonly Splice[]): Float32Array {
  const sorted = [...splices].sort((a, b) => a.at - b.at)
  const silence = sorted.map((s) => Math.round(s.seconds * sampleRate))
  const out = new Float32Array(samples.length + silence.reduce((a, b) => a + b, 0))
  let from = 0
  let to = 0
  sorted.forEach((s, i) => {
    const cut = Math.min(samples.length, Math.max(from, Math.round(s.at * sampleRate)))
    out.set(samples.subarray(from, cut), to)
    to += cut - from + silence[i]
    from = cut
  })
  out.set(samples.subarray(from), to)
  return out
}

export interface TimedShot {
  panelId: number
  effect: VideoEffect
  flash: boolean
  start: number
  end: number
}

export interface Timeline {
  splices: Splice[]
  /** The voiced reel plus the splices plus the tail. */
  durationSeconds: number
  /** The track's second at reel 0 (negative: the music enters late). null without music. */
  musicStartSeconds: number | null
  /** Reel time of the drop (the chosen drop, one beat before its sentence). null without music. */
  dropAtSeconds: number | null
  shots: TimedShot[]
  /** Every script word with its span in REEL seconds (splices applied), for captions. The cta's `sentence` is `script.sentences.length`. */
  words: ReelWord[]
}

export interface ReelWord extends Span {
  text: string
  sentence: number
}

export interface MusicInput {
  /** Track seconds. */
  beats: readonly number[]
  bpm: number | null
  dropSeconds: number
}

/**
 * Whole-frame shot lengths: a clip rendered for 1.37 s at 30 fps is 41 frames (1.3667 s), and after twenty cuts the
 * picture has drifted a fifth of a second off the voice. Cuts are rounded to frames once, here, and each clip is
 * the difference of two rounded cuts, so the drift cannot accumulate. A shot is never under one frame.
 */
export function shotFrames(shots: readonly Pick<TimedShot, 'start'>[], totalSeconds: number, fps: number): number[] {
  const total = Math.max(shots.length, Math.round(totalSeconds * fps))
  const cuts = shots.map((s, i) => (i === 0 ? 0 : Math.round(s.start * fps)))
  for (let i = 1; i < cuts.length; i++) cuts[i] = Math.max(cuts[i], cuts[i - 1] + 1)
  for (let i = cuts.length - 1; i >= 0; i--) cuts[i] = Math.min(cuts[i], total - (cuts.length - i))
  return cuts.map((c, i) => (cuts[i + 1] ?? total) - c)
}

/** `spans` are per script word of `voiceText(script).words`, in the original voice's seconds. */
export function buildTimeline(script: ShortScript, spans: readonly Span[], voiceSeconds: number, music?: MusicInput): Timeline {
  const voice = voiceText(script)
  if (spans.length !== voice.words.length) throw new Error(`timeline: ${spans.length} word times for ${voice.words.length} words`)

  const splices: Splice[] = []
  script.sentences.forEach((s, i) => {
    const first = voice.sentenceFirst[i]
    if (!s.pauseBefore || first >= spans.length) return
    const start = spans[first].start
    const mid = first === 0 ? 0 : (spans[first - 1].end + start) / 2
    splices.push({ at: Math.min(Math.max(mid, 0), start), seconds: s.pauseBefore })
  })
  const shift = (t: number) => splices.reduce((sum, s) => (s.at <= t ? sum + s.seconds : sum), t)

  // The drop sentence opens the reel too early for the drop to precede it: silence at the head makes room, so the
  // drop is heard (it lands at reel 0) instead of being cut off.
  const dropIndex = script.sentences.findIndex((s) => s.drop)
  const beat = music?.bpm ? 60 / music.bpm : T.defaultBeatSeconds
  if (music && dropIndex >= 0) {
    const lead = beat - shift(spans[voice.sentenceFirst[dropIndex]].start)
    if (lead > 0) splices.push({ at: 0, seconds: lead })
  }
  const added = splices.reduce((sum, s) => sum + s.seconds, 0)
  const durationSeconds = voiceSeconds + added + T.tailSeconds

  // Every cut in order: its panel, effect, and the sentence it belongs to (for the snapping bound).
  const cuts: { shot: Omit<TimedShot, 'start' | 'end'>; start: number; sentenceStart: number }[] = []
  script.sentences.forEach((s, i) => {
    const sentenceStart = shift(spans[voice.sentenceFirst[i]]?.start ?? 0)
    for (const shot of s.shots) {
      const word = spans[voice.sentenceFirst[i] + shot.atWord]
      const start = Math.max(cuts.at(-1)?.start ?? 0, shift(word?.start ?? 0))
      cuts.push({ shot: { panelId: shot.panelId, effect: shot.effect, flash: !!shot.flash }, start, sentenceStart })
    }
  })
  if (cuts.length) cuts[0].start = 0

  let musicStartSeconds: number | null = null
  let dropAtSeconds: number | null = null
  if (music && dropIndex >= 0) {
    dropAtSeconds = shift(spans[voice.sentenceFirst[dropIndex]].start) - beat
    musicStartSeconds = music.dropSeconds - dropAtSeconds
    const beats = music.beats.map((b) => b - musicStartSeconds!)
    const original = cuts.map((c) => c.start)
    for (let i = 1; i < cuts.length; i++) {
      const lo = Math.max(
        original[i] - T.snapWindowSeconds,
        cuts[i - 1].start + T.minShotSeconds,
        cuts[i].sentenceStart - T.snapWindowSeconds,
      )
      const hi = Math.min(original[i] + T.snapWindowSeconds, (original[i + 1] ?? durationSeconds) - T.minShotSeconds)
      let best: number | null = null
      for (const b of beats) {
        if (b < lo || b > hi) continue
        if (best === null || Math.abs(b - original[i]) < Math.abs(best - original[i])) best = b
      }
      if (best !== null) cuts[i].start = best
    }
  }

  const shots = cuts.map((c, i) => ({ ...c.shot, start: c.start, end: cuts[i + 1]?.start ?? durationSeconds }))
  const words = voice.words.map((text, i) => {
    const sentence = i >= voice.ctaFirst ? script.sentences.length : voice.sentenceFirst.filter((first) => first <= i).length - 1
    const start = shift(spans[i].start)
    return { text, start, end: Math.max(start, shift(spans[i].end)), sentence }
  })
  return { splices, durationSeconds, musicStartSeconds, dropAtSeconds, shots, words }
}
