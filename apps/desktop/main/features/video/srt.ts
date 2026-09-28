import { cleanNarrationText } from '../narration/prompts/common'
import type { PlannedClip } from './clipPlan'

/**
 * Subtitles (SubRip .srt) for YouTube: ONE cue per narrated panel, shown for
 * exactly as long as the panel is — from the end of its pause to the end of
 * its speech, on the clip plan the render itself used. Pure: the DB reads and
 * the save dialog live in subtitles.ts, so this runs under plain node in
 * tools/checks/srt.check.ts. Ported from the pre-git Python app's
 * transcript_export.py.
 *
 * The timing needs no audio file: the plan comes from `audio_results`
 * (duration + pause), which outlive the wavs. Measured on chapter 31 against
 * the rendered video: panel boundaries within ~0.07 s, chapter length within
 * 0.05 s.
 *
 * Do NOT split a panel into several timed cues. That was tried: dividing a
 * panel's time by character count put the split points a median 1.2 s (worst
 * 3.3 s) away from where the voice actually paused — TTS does not speak at an
 * even rate — which is exactly what reads as "out of sync". The panel is the
 * finest unit whose timing is actually known; YouTube wraps a long cue itself.
 */

export interface SubtitleCue {
  /** Seconds from the start of the video. */
  start: number
  end: number
  text: string
}

/** A chapter's cues from its clip plan. `textByPanel` is the raw narration, as stored. */
export function cuesFromClips(clips: PlannedClip[], textByPanel: Map<number, string>): SubtitleCue[] {
  return clips.flatMap((clip) => {
    const text = cleanNarrationText(textByPanel.get(clip.panelId) ?? '')
    // Speech starts after the clip's pause — the picture is already moving.
    return text ? [{ start: clip.start + clip.pause, end: clip.start + clip.duration, text }] : []
  })
}

export function offsetCues(cues: SubtitleCue[], seconds: number): SubtitleCue[] {
  return cues.map((c) => ({ ...c, start: c.start + seconds, end: c.end + seconds }))
}

/** `HH:MM:SS,mmm`, rounded on whole milliseconds so 59.9996 can't print as `00:00:59,1000`. */
export function formatSrtTime(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000))
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`
}

export function toSrt(cues: SubtitleCue[]): string {
  return cues
    .filter((c) => c.text.trim() && c.end > c.start)
    .map((c, i) => `${i + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${c.text.trim()}\n`)
    .join('\n')
}
