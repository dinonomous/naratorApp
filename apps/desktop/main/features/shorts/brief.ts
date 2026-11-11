/**
 * The brief (plan 32 S7): the ONE text a Shorts writer reads, whether it is the app's graph or an MCP client
 * (S8). Two parts so the scope step stays cheap: the SERIES part (every chapter's one line, the open threads,
 * the cast, the creator's direction) picks the chapters; the CHAPTERS part (one line per panel that became a clip)
 * is only built for the chosen ones. Pure and import-free: briefData.ts loads the rows,
 * tools/checks/shortBrief.check.ts pins the sizes under plain node. Title-free on purpose.
 */

export interface BriefPanel {
  id: number
  /** Crop width / height of the video frame (hand trim, else auto frame, else the whole panel); null when unknown. */
  ratio: number | null
  /** Names tagged on the panel's faces; empty when none are named. */
  faces: string[]
  scene: string
  /** The panel's rendered narration (first sentence, clipped); empty when it has none. */
  narration?: string
}

export const estimateTokens = (text: string) => Math.ceil(text.length / 4)

/** The first `max` words of `text`, with an ellipsis when cut. */
export function clipWords(text: string, max: number): string {
  const words = text.split(/\s+/).filter(Boolean)
  return words.length <= max ? words.join(' ') : `${words.slice(0, max).join(' ')}...`
}

export function formatSeriesPart(input: {
  cast: string[]
  direction: string
  threads: string[]
  chapters: { chapterNumber: number; line: string }[]
  maxDirection: number
}): string {
  const direction = input.direction.replace(/\s+/g, ' ').trim().slice(0, input.maxDirection)
  const parts: string[] = []
  if (input.cast.length > 0) parts.push(`CAST (names the narrator uses): ${input.cast.join(', ')}`)
  if (direction) parts.push(`CREATOR'S DIRECTION: ${direction}`)
  if (input.threads.length > 0) parts.push('OPEN THREADS:', ...input.threads.map((t) => `- ${t}`))
  parts.push('NARRATED CHAPTERS, one line each:', ...input.chapters.map((c) => `[ch${c.chapterNumber}] ${c.line}`))
  return parts.join('\n')
}

export function formatChaptersPart(chapters: { chapterNumber: number; panels: BriefPanel[] }[]): string {
  return chapters
    .map(
      (c) =>
        `--- Chapter ${c.chapterNumber} (${c.panels.length} panels: id | video-frame w/h | faces | scene | narration) ---\n` +
        c.panels
          .map(
            (p) =>
              `${p.id} | ${p.ratio === null ? '?' : p.ratio.toFixed(2)} | ${p.faces.join(', ') || '-'} | ${p.scene}${p.narration ? ` | "${p.narration}"` : ''}`,
          )
          .join('\n'),
    )
    .join('\n\n')
}
