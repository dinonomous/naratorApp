/**
 * Shared by the narrate bake-off scripts. Pure: no DB, no network.
 *
 * Batch k's prompt carries the tail of batch k-1's PROSE (the app's continuityHint),
 * so a replay cannot prebuild every prompt: the builder leaves SENTINEL where the
 * hint goes and whoever runs a batch (a model runner, or the Claude subagent through
 * narrate-next) fills it from what that model itself wrote for the earlier batches.
 */
export const SENTINEL = '<<<CONTINUITY_HINT>>>'
const CONTINUITY_LINE_COUNT = 8

/** Copy of continuityHint in main/features/narration/narration.ts (not importable: it pulls in the DB). */
export function continuityHint(spokenSoFar: string[]): string {
  const tail = spokenSoFar
    .join(' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-CONTINUITY_LINE_COUNT)
  if (tail.length === 0) return ''
  return (
    'Lines you have already spoken in this chapter, most recent last. Everything here is established:\n' +
    "whatever you called a person in these lines is that person's name for the rest of the chapter,\n" +
    'and these beats have already been told. Continue straight on from them — same voice, same\n' +
    'identifiers — without re-telling a beat or reusing a phrasing:\n' +
    tail.map((line) => `- ${line}`).join('\n')
  )
}

/** The hint is joined to the memory block with '\n', and omitted entirely when empty. */
export function fillContinuity(prompt: string, spokenSoFar: string[]): string {
  const hint = continuityHint(spokenSoFar)
  return prompt.replace(`\n${SENTINEL}`, hint ? `\n${hint}` : '')
}

export interface BatchPrompt {
  batch: number
  panelIds: number[]
  wordBudget: number
  prompt: string
}

export interface ChapterPrompts {
  id: string
  series: string
  chapterNumber: number
  mode: string
  sampling: { temperature: number; topK: number; topP: number }
  /** Prose already "spoken" before batch 1 (the previous chapter's tail); empty for chapter 1. */
  seedSpokenSoFar: string[]
  /** The contract (system message), identical for every batch; absent in prompts built before plan 33 P3, where `prompt` is everything. */
  system?: string
  batches: BatchPrompt[]
}

export const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length
