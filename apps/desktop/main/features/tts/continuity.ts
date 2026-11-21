import type { SpeechContext } from './engines/types'

/**
 * Which neighbouring audio a panel's line is voiced against (plan 35), for an engine with `continuity`. Pure and
 * import-free (tools/checks/ttsContinuity.check.ts).
 *
 * Each side carries the request ids of the audio next to it (when that audio is usable) and its text. What is SENT
 * is one of the two per side (stitchFields): the ids, which condition the voice on the sound itself, and the text
 * only where there are none, or where the model takes no ids. A run of ids stops at the first neighbour without
 * usable ones, so an id never skips over a line it wasn't next to.
 */

/** ElevenLabs: "The request IDs should be no older than two hours." Ten minutes spare for a chapter still voicing. */
export const STITCH_MAX_AGE_MS = 110 * 60_000
/** "A maximum of 3 request_ids can be sent", per side. */
export const STITCH_MAX_IDS = 3
/** Text context per side: about two sentences, enough for intonation, and small if it turns out to be billed. */
export const CONTEXT_CHARS = 300

export interface ChapterLine {
  panelId: number
  /** What the voice says for this panel (ttsSynth's spokenText). Empty = a silent panel, skipped as context. */
  spoken: string
  /** This engine's request ids for the panel's current audio, oldest first. Empty when it has none it could reuse. */
  requestIds: string[]
  /** When that audio was voiced, in ms; null = never voiced. */
  voicedAtMs: number | null
}

/**
 * The context for `panelId` among `lines` (the chapter's lines in reading order), or undefined if it isn't one.
 * `stitchAfter: false` while the whole chapter is re-voiced in order: the audio after this line is about to be
 * replaced, so that side gets no ids.
 */
export function speechContext(
  lines: ChapterLine[],
  panelId: number,
  nowMs: number,
  { stitchAfter = true }: { stitchAfter?: boolean } = {},
): SpeechContext | undefined {
  const spoken = lines.filter((l) => l.panelId === panelId || l.spoken.trim())
  const at = spoken.findIndex((l) => l.panelId === panelId)
  if (at < 0) return undefined
  const before = spoken.slice(0, at)
  const after = spoken.slice(at + 1)
  const usable = (l: ChapterLine) => l.requestIds.length > 0 && l.voicedAtMs !== null && nowMs - l.voicedAtMs < STITCH_MAX_AGE_MS

  const previousIds: string[] = []
  for (let i = before.length - 1; i >= 0 && previousIds.length < STITCH_MAX_IDS && usable(before[i]); i--)
    previousIds.unshift(...before[i].requestIds)
  const nextIds: string[] = []
  for (let i = 0; stitchAfter && i < after.length && nextIds.length < STITCH_MAX_IDS && usable(after[i]); i++)
    nextIds.push(...after[i].requestIds)

  const context: SpeechContext = { previousIds: previousIds.slice(-STITCH_MAX_IDS), nextIds: nextIds.slice(0, STITCH_MAX_IDS) }
  if (before.length) context.previousText = tail(joined(before.slice(-2)), CONTEXT_CHARS)
  if (after.length) context.nextText = head(joined(after.slice(0, 2)), CONTEXT_CHARS)
  return context
}

const joined = (lines: ChapterLine[]) => lines.map((l) => l.spoken.trim()).join(' ')

/** The last `max` characters, starting on a word. */
export function tail(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(-max)
  const space = cut.indexOf(' ')
  return space < 0 ? cut : cut.slice(space + 1)
}

/** The first `max` characters, ending on a word. */
export function head(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return space < 0 ? cut : cut.slice(0, space)
}

/**
 * The context of one piece of a line. A single-piece line (nearly every panel) takes the line's own context. A
 * line split in pieces stitches each piece to the one before it, and only the outer pieces face the neighbours.
 */
export function pieceContext(line: SpeechContext | undefined, index: number, pieces: string[], earlier: (string | null)[]): SpeechContext {
  const first = index === 0
  const last = index === pieces.length - 1
  const context: SpeechContext = { previousIds: [], nextIds: last ? (line?.nextIds ?? []) : [] }
  if (first) {
    context.previousIds = line?.previousIds ?? []
    context.previousText = line?.previousText
  } else {
    if (earlier.every((id) => id)) context.previousIds = [...(line?.previousIds ?? []), ...(earlier as string[])].slice(-STITCH_MAX_IDS)
    context.previousText = tail(pieces[index - 1], CONTEXT_CHARS)
  }
  context.nextText = last ? line?.nextText : head(pieces[index + 1], CONTEXT_CHARS)
  return context
}

/**
 * The request body's continuity fields: per side the ids when there are any and the model takes them, else the
 * text. Never both: ElevenLabs ignores a side's text when it has ids, and the text might be billed.
 */
export interface StitchFields {
  previous_request_ids?: string[]
  next_request_ids?: string[]
  previous_text?: string
  next_text?: string
}

export function stitchFields(context: SpeechContext, takesIds: boolean): StitchFields {
  const previous = takesIds && context.previousIds.length > 0
  const next = takesIds && context.nextIds.length > 0
  return {
    ...(previous ? { previous_request_ids: context.previousIds } : context.previousText ? { previous_text: context.previousText } : {}),
    ...(next ? { next_request_ids: context.nextIds } : context.nextText ? { next_text: context.nextText } : {}),
  }
}
