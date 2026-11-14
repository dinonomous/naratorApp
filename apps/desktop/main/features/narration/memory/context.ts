/**
 * How story memory reads in the narrator's prompt (plan 31). Import-free: storyMemory.ts loads the rows,
 * tools/checks/storyMemory.check.ts runs this under plain node.
 *
 * Everything is "as of chapter N": a row from chapter N or later is never shown, so a chapter narrated again
 * long after later ones never reads what they wrote.
 */

export interface ChapterText {
  chapterNumber: number
  text: string
}

/** A character unseen for this many chapters comes back as a returning character (their card says so). */
export const RETURNING_AFTER = 5

/**
 * The first sentence of a summary: the stand-in line for a chapter summarized before lines existed. A full stop
 * after a title ("Mr. Angelini") does not end it.
 */
export function firstSentence(text: string): string {
  const match = text.trim().match(/^[\s\S]*?(?<!\b(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|Lt|Capt|Gen|Prof))[.!?](?=\s|$)/)
  return (match?.[0] ?? text).trim()
}

/**
 * The memory section of the narration prompt for chapter N: one tagged line per older chapter, the full summary
 * of the last `detailChapters`, and the threads open when N starts.
 */
export function formatMemoryContext(input: {
  chapterNumber: number
  detailChapters: number
  summaries: ChapterText[]
  lines: ChapterText[]
  threads: string[]
}): string {
  const n = input.chapterNumber
  const firstDetail = n - input.detailChapters
  const summaries = new Map(input.summaries.filter((s) => s.chapterNumber < n).map((s) => [s.chapterNumber, s.text]))
  const lines = new Map(input.lines.filter((l) => l.chapterNumber < n).map((l) => [l.chapterNumber, l.text]))
  const chapters = [...new Set([...summaries.keys(), ...lines.keys()])].sort((a, b) => a - b)

  const older = chapters
    .filter((c) => c < firstDetail)
    .map((c) => `[ch${c}] ${lines.get(c) ?? firstSentence(summaries.get(c) ?? '')}`)
    .filter((l) => !l.endsWith('] '))
  const recent = chapters.filter((c) => c >= firstDetail && summaries.has(c)).map((c) => `Chapter ${c}: ${summaries.get(c)}`)

  const parts = ['## Memory Context', '']
  if (older.length === 0 && recent.length === 0) parts.push('This is the beginning of the story.', '')
  if (older.length > 0) {
    parts.push(
      '### Story So Far',
      'One line per earlier chapter. The [chN] tag says which chapter it happened in, so you can call back to it ' +
        '("back when she stole the blade"); never say the tag or a chapter number out loud.',
      ...older,
      '',
    )
  }
  if (recent.length > 0) parts.push('### Previous Chapter Summaries', ...recent, '')
  if (input.threads.length > 0) parts.push('### Open Story Threads', ...input.threads.map((t) => `- ${t}`))
  return parts.join('\n').trimEnd()
}

export interface CharacterCard {
  name: string
  description: string | null
  /** Who they are to the story as of this chapter (character_notes). */
  note?: string | null
  /** The last chapter before this one their face was named in, when that was RETURNING_AFTER+ chapters ago. */
  returningFrom?: number | null
}

/**
 * The "## Known Characters" cards for one batch: appearance, the story note, and a returning flag. The rule for
 * returning characters is stated once, under the cards, only when one of them is.
 */
export function formatCharacterCards(cards: CharacterCard[]): string {
  const blocks = cards.map((c) => {
    const lines = [`${c.name.toUpperCase()}: ${(c.description || 'appearance not yet described').trim()}`]
    if (c.note) lines.push(`Story so far: ${c.note.trim()}`)
    if (c.returningFrom) lines.push(`Returning: last seen in chapter ${c.returningFrom}.`)
    return lines.join('\n')
  })
  if (cards.some((c) => c.returningFrom)) {
    blocks.push(
      'A RETURNING character has been away for a while: the first time they appear, re-introduce them in one clause ' +
        '(who they are to the story). If their story note has a running bit, call it back and push it one step ' +
        'further; never repeat it word for word.',
    )
  }
  return blocks.join('\n\n')
}

/** Parses a stored thread list, tolerating a row that is not a JSON array of strings. */
export function parseThreads(text: string | undefined): string[] {
  if (!text) return []
  try {
    const parsed: unknown = JSON.parse(text)
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string' && t.trim() !== '') : []
  } catch {
    return []
  }
}
