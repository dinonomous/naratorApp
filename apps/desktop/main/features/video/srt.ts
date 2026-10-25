/**
 * Subtitles (SubRip .srt) for YouTube: the file format and offsets. The CUES (short, balanced, timed from the
 * stored word timings) are built per panel by features/subtitles/cues.ts, driven from subtitles.ts. Pure, so
 * tools/checks/srt.check.ts runs it under plain node.
 */

export interface SubtitleCue {
  /** Seconds from the start of the video. */
  start: number
  end: number
  text: string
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
