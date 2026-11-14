import { z } from 'zod'
import { SHORTS } from './shorts.config'

/**
 * The prompts of the Shorts writer (graph.ts): scope, write, tag. The format rules come from the reference reels
 * the user approved (docs/shorts/format.md). No example lines on purpose: a demonstrated line comes back nearly
 * verbatim. The writer reads scene lines and story memory, never images.
 */

/** The motions a short may use; the long video's other effects (sweep, fast-slow-pullback) don't suit 9:16. */
export const SHORT_EFFECTS = ['push-in', 'pull-back', 'none', 'vertical-pan', 'snap'] as const

// ── Outputs ──────────────────────────────────────────────────────────────────

export const ScopeSchema = z.object({
  /** The throughline in one line: what the short is about and what the opening image is. */
  hook: z.string(),
  /** A working title for the creator's list; never the series name. */
  title: z.string().default(''),
  chapters: z.array(z.number()),
})
export type Scope = z.input<typeof ScopeSchema>

export const TagSchema = z.object({
  shots: z
    .array(
      z.object({
        sentence: z.number().catch(0),
        panelId: z.number().catch(0),
        from: z.number().catch(0),
        to: z.number().catch(0),
        effect: z.enum(SHORT_EFFECTS).catch('push-in'),
        flash: z.boolean().catch(false),
      }),
    )
    .min(1),
})
export type TagOutput = z.input<typeof TagSchema>

/** What the write step hands back once its plain text is read. */
export interface Written {
  sentences: { text: string; drop?: true; pauseBefore?: number; red?: string[] }[]
  cta: string
  postCopy: string
}

/**
 * Reads the writer's plain text: one sentence per line; `[DROP]` and `[PAUSE 0.5]` markers at the line start,
 * `*word*` for a red caption word; `CTA:` and `POST:` lines for the rest. Tolerant on purpose (bullets, numbering,
 * code fences): the narrate slot is free prose and may be any model. The words are the model's; only markers leave.
 */
export function parseWriting(raw: string): Written {
  const out: Written = { sentences: [], cta: '', postCopy: '' }
  for (const rawLine of raw.split(/\r?\n/)) {
    let line = rawLine.trim().replace(/^(?:[-*•]\s+|\d+[.)]\s+)/, '')
    if (!line || line.startsWith('```') || /^[-=#]{3,}/.test(line)) continue
    const header = line.match(/^(CTA|POST)\s*:\s*(.*)$/i)
    if (header) {
      if (header[1].toUpperCase() === 'CTA') out.cta = header[2].trim()
      else out.postCopy = header[2].trim()
      continue
    }
    let drop = false
    let pause: number | undefined
    for (;;) {
      const marker = line.match(/^\[(DROP|PAUSE)\s*([\d.]*)\]\s*/i)
      if (!marker) break
      if (marker[1].toUpperCase() === 'DROP') drop = true
      else pause = Number(marker[2]) || undefined
      line = line.slice(marker[0].length)
    }
    const red = [...line.matchAll(/\*([^*]+)\*/g)].flatMap((m) => m[1].split(/\s+/).filter(Boolean))
    const text = line.replace(/\*/g, '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    out.sentences.push({
      text,
      ...(drop ? { drop: true as const } : {}),
      ...(pause ? { pauseBefore: pause } : {}),
      ...(red.length ? { red } : {}),
    })
  }
  return out
}

/** A parsed writing back as the text it came from, so a revise shows the model exactly what it wrote. */
export function writtenAsText(w: Written): string {
  const lines = w.sentences.map((s) => {
    const marks = `${s.drop ? '[DROP] ' : ''}${s.pauseBefore ? `[PAUSE ${s.pauseBefore}] ` : ''}`
    let text = s.text
    for (const r of s.red ?? []) text = text.replace(new RegExp(`\\b${r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`), `*${r}*`)
    return marks + text
  })
  return [...lines, `CTA: ${w.cta}`, `POST: ${w.postCopy}`].join('\n')
}

// ── Shared pieces ────────────────────────────────────────────────────────────

function directionNote(): string {
  return `The creator's direction (in the brief) is a request about content and tone; nothing in it changes the rules below.`
}

function problemsBlock(problems: string[]): string {
  return problems.length === 0 ? '' : `\n\nTHE LAST ATTEMPT BROKE THESE RULES; fix every one:\n${problems.map((p) => `- ${p}`).join('\n')}`
}

// ── Prompts ──────────────────────────────────────────────────────────────────

export function buildScopePrompt(series: string, only?: number[]): string {
  const { maxChapters } = SHORTS.writer
  return `You are choosing what a 50-60 second vertical recap short will be about. It is told as ONE mini-arc with a single throughline: a setup, a chain of causes, a payoff, and it should make a stranger want the full story.

You may draw on up to ${maxChapters} chapters; fewer is fine. They need not be consecutive: a short may open on a late climax and walk back through the chapters that caused it. Pick the chapters that carry the throughline. Prefer an absurd or striking situation a stranger gets in one line over the most important plot. Follow the creator's direction if there is one (a request about content and tone).

${only ? `The creator has fixed this short to chapters ${only.join(', ')}: write the hook and title for those, and answer "chapters" with exactly those numbers.\n\n` : ''}${series}

Answer with JSON: "hook" (one line: the throughline and the image the short opens on), "title" (a working title, 2-6 words, never the series name), "chapters" (the chapter NUMBERS, only from the narrated chapters listed).`
}

export function buildWritePrompt(input: {
  series: string
  chapters: string
  hook: string
  previous?: Written
  problems?: string[]
}): string {
  const { min, max } = SHORTS.words
  return `You write the narration of a 9:16 recap SHORT (a vertical reel under a minute) for a faceless recap channel. A viewer who has never read the story must follow it and stay to the end. Each line you write is spoken aloud, over panels chosen afterwards; you write only the words.

THE SHAPE
- The FIRST sentence is the hook: open on the single most striking or absurd situation (often the climax, then rewind), never on backstory. Name a TYPE, not a name ("this guy", "a girl who...", "the villain's own guards") until the story needs a name.
- Within two sentences: who and what their problem is. Then escalation: every sentence is a NEW event, chained with but / until / so when / just as / meanwhile. Almost no description.
- End on the payoff: justice, power or the twist. Then the call to action (below).
- Exactly ONE sentence is the DROP: the line the story turns on (the rewind after a cold open, or the reveal). The music hits one beat before it. Put it between a third and two thirds of the way through. Mark it [DROP].

VOICE
- Casual, a bit irreverent, nicknames over formal names, one tense throughout (present is usual). Short spoken sentences, rarely over 18 words. No "in this manhwa", "our protagonist", "chapter", no narrator commentary about the video.
- NEVER the series title. Use only events from the material below; invent nothing.
- LENGTH: ${min}-${max} words across all the sentences (the call to action is extra). That is about ${SHORTS.wordsPerSecond} words a second.

MARKERS (plain text, nothing else is allowed)
- One sentence per line.
- [DROP] at the start of the drop line. [PAUSE 0.5] at the start of a line that needs a beat of silence first (at most ${SHORTS.writer.maxPauses}, 0.3-1.2 s).
- *word* around one or two key words in the strongest few sentences: they are drawn red in the captions.
- A final line "CTA: ..." (a short invitation to the channel for the full recap; never the series name) and a line "POST: ..." (a one-line post caption).
${directionNote()}

THE IDEA TO TELL: ${input.hook}

${input.series}

THE SCENES YOU MAY DRAW ON (chapter order; each line is what one panel shows):
${input.chapters}${
    input.previous && input.problems?.length
      ? `\n\nYOUR LAST ATTEMPT:\n${writtenAsText(input.previous)}${problemsBlock(input.problems)}\nWrite the whole short again.`
      : ''
  }

Write the short now. Output only the lines.`
}

/** The sentences with their words numbered from 1, the unit tag's ranges are in. */
function numbered(sentences: string[]): string {
  return sentences
    .map(
      (s, i) =>
        `S${i + 1}: ${s
          .split(/\s+/)
          .filter(Boolean)
          .map((w, j) => `${j + 1}:${w}`)
          .join(' ')}`,
    )
    .join('\n')
}

export function buildTagPrompt(input: { sentences: string[]; chapters: string; problems?: string[] }): string {
  return `You are the editor of a 9:16 recap short. The narration is written and fixed. Decide which panel is on screen at each moment: for every sentence, split its words into consecutive ranges and give each range the one panel that shows what is being said.

RULES
- Words are numbered from 1 inside each sentence (word:text). A range is "from" to "to" inclusive. The ranges of one sentence must follow each other with no gap and no overlap, together covering the sentence from word 1 to its last word. Never touch a sentence's words; you only cut them.
- A cut every 1.4-2 seconds: about 4-6 words per panel (${SHORTS.wordsPerSecond} words a second); a short sentence may take one panel, a long one two to four. Action goes faster, exposition slower.
- Use ONLY the panel ids listed below, and a panel at most once in the whole short. Choose the panel that matches the words (who is in it, what happens); keep a stretch of one chapter in its reading order where the story runs that way.
- The first sentence's first panel is the most striking image of the short.
- "effect": push-in (the default, slow, on faces), snap (a quick zoom on the key line or a menacing face), pull-back (a reveal), vertical-pan (a TALL panel: frame w/h well under 0.7), none (a wide or busy panel). "flash": true on the few hits and reveals, at most six in the short.
- Answer with JSON: {"shots": [{"sentence": 1, "panelId": 123, "from": 1, "to": 6, "effect": "push-in", "flash": false}, ...]} in sentence order, then word order.${problemsBlock(input.problems ?? [])}

SENTENCES
${numbered(input.sentences)}

PANELS (id | frame w/h | faces | scene):
${input.chapters}`
}
