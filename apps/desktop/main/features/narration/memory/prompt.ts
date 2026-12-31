import { z } from 'zod'

/**
 * The end-of-chapter memory call (storyMemory.finalizeChapter, plan 31): one structured answer that becomes what
 * later chapters remember. The chapter's summary, its one line, the open threads, and the cast notes that changed.
 */

export const MAX_THREADS = 8

export const chapterMemorySchema = z.object({
  summary: z.string().trim().min(1).describe('3-5 sentences: a story-bible entry for this chapter'),
  line: z.string().trim().min(1).describe('This chapter in one sentence'),
  threads: z.array(z.string()).max(MAX_THREADS).describe('The open story questions after this chapter'),
  characterNotes: z
    .array(z.object({ name: z.string(), note: z.string() }))
    .describe('An updated note for each listed character whose place in the story changed in this chapter'),
  corrections: z
    .array(
      z.object({
        member: z.string(),
        // Plain strings, not nullable: OpenCode Go's strict json_schema wants every field
        // required, while Gemini refuses `type: ["string","null"]`. Empty string = unchanged.
        description: z.string().catch('').describe('New description, or an empty string when unchanged'),
        name: z.string().catch('').describe('New name, or an empty string when unchanged'),
        evidence: z.string(),
      }),
    )
    .default([])
    .describe("Fixes to a listed character's name or description, each quoting this chapter. Usually none"),
})

export function buildChapterMemoryPrompt(input: {
  chapterNumber: number
  narration: string
  threads: string[]
  /** The characters whose faces are in this chapter, with their note as of the chapter before (null: none yet). */
  cast: { name: string; description: string; note: string | null }[]
}): string {
  const threads = input.threads.length ? input.threads.map((t) => `- ${t}`).join('\n') : '(none yet)'
  const cast = input.cast.length
    ? input.cast.map((c) => `- ${c.name} (${c.description.trim() || 'no description yet'}): ${c.note ?? '(no note yet)'}`).join('\n')
    : '(none)'
  return `You keep the story bible for a manhwa recap channel. Chapter ${input.chapterNumber} was just narrated; record what later chapters must remember.

## Chapter ${input.chapterNumber} narration
${input.narration}

## Open story threads before this chapter
${threads}

## Characters in this chapter, with their notes so far
${cast}

Write:
- summary: 3-5 sentences. A story-bible entry, not a recap: keep every name, say what changed (who met whom, who has what, where people are now, who now wants what), keep cause and effect. Plain and factual, no drama.
- line: the chapter in ONE sentence, naming who did what. It is all a reader of chapter ${input.chapterNumber + 30} will see of this one.
- threads: the open story questions after this chapter, at most ${MAX_THREADS}. Keep the ones still open, drop the ones this chapter answered, add new ones. Only questions a viewer would still be waiting on chapters from now (a secret, a goal, a feud), never a moment-level one ("what did she see outside the car?").
- characterNotes: only for characters listed above whose standing changed in this chapter, a note of at most two sentences that REPLACES their old one: who they are to the main cast, what they want, and any running bit (a crush, a feud, a catchphrase, a habit) with how far it has gone. Keep what the old note said unless this chapter changed it. Leave out characters this chapter did not change, and never add characters that are not listed.
- corrections: normally empty. Only when this chapter shows a listed character's name or description above is wrong: a name when the story now gives a proper name to someone listed only by a title or nickname (the old name is kept as another name for them), a description when it no longer fits who they are. member is the name as listed; name and description hold the new value, or an empty string when that field is not changing; evidence is a short quote, word for word, from the narration above that shows it. Without such a quote, leave it out.`
}
