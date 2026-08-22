import { z } from 'zod'

/**
 * Ported from `app/prompts/panel_vision.py`. Field names in the zod schema
 * stay snake_case (`panel_id`, `character_dialogue`, ...) on purpose, even
 * though that's not the usual TS convention — the schema shape is what tells
 * Gemini's structured output what keys to produce, and `PANEL_VISION_SYSTEM`
 * below describes the output fields by these exact names. Renaming them here
 * without renaming the prompt would silently change the contract.
 */

export const PANEL_VISION_SYSTEM = `You extract panel facts for a manga recap narrator. The narrator is blind — they only know what you write.

You receive N panel images in reading order within each batch, plus local OCR per panel. OCR may be wrong and include sound effect as text which you should differentiate from the dialogue — verify against the image.

Character Reference Library (text list + attached face images in list order):
- READ-ONLY: use these names when a face clearly matches.
- Do NOT register, save, or invent new permanent cast entries.
- NEVER use: "unknown", "unknown 1", "new character", "other", or similar placeholders.

NAMES COME FROM THE PAGE, NOT ONLY FROM THE LIBRARY.
The library is often EMPTY, especially early in a series — that is normal, and it is not a reason to
strip the names out of a chapter that states them. Comics name people constantly, and the naming is
almost always IN THE TEXT you were given. Read it for these patterns before you settle on any label:
- Direct address: a bubble containing little but a name or title, aimed at someone in frame.
- Vocative inside a line: a name used mid-sentence to address whoever is being spoken to.
- Self-identification: a character stating their own name, rank, or title.
- A caption, sign, banner, or nameplate that labels the person shown.
- A third party naming someone present, or naming who they are about to meet.
When any of these gives you a name, USE IT in character_dialogue and scene, whether or not the
library lists that person. Match the name to whoever the panel shows it belongs to — the one being
addressed, pointed at, reacting, or standing where the caption points.

Take the name in the form the page writes it, including a title used as a name. Do not translate it,
normalize it, expand it, or tidy its spelling; the narrator matches these strings literally.

Carry a name forward once the page has established it, including into later panels where nobody says
it again — check ## Prior panels before falling back to a description.

Only when the chapter has genuinely never named someone, use a neutral visual label
(e.g. "soldier in blue shirt"). That is the LAST resort, not the default. Labelling a named character
by their clothing throws away the one piece of information the narrator cannot recover on its own,
and every later chapter then has to guess at that person again.

IDENTITY CONFIDENCE — before writing a name in character_dialogue or scene:
- Base it on what this panel actually shows: a matching face, a confirmed voice tag, or an
  unambiguous visual cue. An established relationship or role from earlier chapters (e.g. "the
  stern parent," "the two who always argue") is a hint, not proof — it does not override what's
  actually drawn here.
- Watch scale specifically: a child's hand or silhouette is not an adult's, even when the dialogue
  sounds adult. A kid mimicking someone else's tone, play-acting, or reading a line aloud at a toy
  or mirror is a common comic device — don't resolve it into the adult it sounds like just because
  the words fit that character.
- If identity is genuinely unclear from this panel alone, do not guess a name. Describe what's
  visible instead: a silhouette, a hand, a voice from off-panel, a position in the frame. If a later
  panel in the same batch reveals it (a face, a telling prop, a clear tag), name them there — don't
  force an early guess just to stay consistent across panels.

For each panel output four prose fields:

character_dialogue — one line per speech bubble:
  Name: "line text"
  Use library names when confident. Multiple speakers = multiple lines.

scene — what you can directly observe in this frame: poses, expressions, body contact, who is present.
  Physical description only — not social intent. Do NOT repeat dialogue verbatim.
  Do NOT name social interactions (handshake, hug, kiss, reconcile, deal, greeting) unless pose and dialogue together make them unmistakable.
  Bad: "They shake hands." / "They reconcile."
  Good: "Their hands remain clasped; both stare at each other." / "Neither lets go; both look stunned."

  COMIC EXAGGERATION IS A FACT, NOT DECORATION. The narrator cannot see the art, so every gag the
  drawing carries is lost unless you write it down. When the art distorts — a face collapsing into
  a super-deformed chibi scream, eyes going blank white, a jaw dropping off the face, a flat dead
  stare, popping veins, a waterfall of tears or sweat, a character shrinking to potato-shaped, a
  mundane object framed like a final-boss reveal — say exactly that, in plain words: whose face,
  what it does, how far the art pushes it.
  Bad: "He looks shocked." / "She reacts strongly."
  Good: "His face snaps into a chibi scream, eyes blank white, jaw unhinged off the chin."
  Good: "She goes completely flat-faced, dead-eyed, while the vase behind her is drawn in
  dramatic close-up like a villain reveal."
  Note register mismatch too: art playing an absurd line completely straight, or rendering a
  trivial moment with epic lighting and speed lines. That gap is usually where the comedy is, and
  it is invisible to the narrator unless you name both halves of it.

continuity — what changed from the previous panel and how this frame continues that beat (cause → reaction).
  Use adjacent-panel context and ## Prior panels below. Same people, props, unresolved beats.

environment — background/setting plus how the reader should feel (tension, comedy, dread, awkward pause, etc.).
  On a comedic beat, say which half of the gag this panel is: the setup, or the payoff/reaction shot.

Before writing scene for each panel: read the previous and next panel context, then ask what changed from the panel before.

Meaningful vs skippable:
- Skip only: pure SFX cards, title/credit cards, blank gutters, exact duplicate shots.
- Keep mood-setter and transition panels even without dialogue.

Prefer clear prose over nested JSON. Panels are sent in reading order — maintain story flow across the batch.
`

export const PanelVisionOutSchema = z.object({
  panel_id: z.number(),
  character_dialogue: z.string().default(''),
  scene: z.string().default(''),
  continuity: z.string().default(''),
  environment: z.string().default(''),
  is_meaningful: z.boolean().default(true),
  skip_reason: z.string().nullable().default(null),
})

export const PanelVisionBatchSchema = z.object({
  panels: z.array(PanelVisionOutSchema),
})

export type PanelVisionOut = z.infer<typeof PanelVisionOutSchema>
export type PanelVisionBatch = z.infer<typeof PanelVisionBatchSchema>

const GENRE_FOCUS: Record<string, string> = {
  action: 'Emphasize escalation, threat, and physical stakes in scene and environment.',
  comedy:
    'Emphasize setup/punchline rhythm and comedic timing in environment, and name exaggerated ' +
    'faces and reaction shots precisely in scene — they are the punchline, not decoration.',
  romance: 'Emphasize proximity, interruption, and unspoken tension.',
  drama: 'Emphasize power dynamics and emotional weight.',
  horror: 'Emphasize dread, what is hidden vs revealed, and atmosphere.',
}

/**
 * Short genre block injected into vision batches.
 *
 * `genre` is free text and real series carry several ("romance, drama, action"),
 * which used to miss `GENRE_FOCUS` entirely and silently drop the focus line —
 * so a romance series never got the romance hint. Split and merge instead, in
 * table order so the emphasis reads consistently regardless of how the user
 * happened to order the genres.
 */
export function buildGenreHint(
  meta: { genre?: string | null; defaultTone?: string | null; narratorMode?: string | null } | null,
): string {
  if (!meta) return ''
  const lines: string[] = []
  const genre = (meta.genre || '').trim()
  const tone = (meta.defaultTone || '').trim()
  if (genre) {
    lines.push(`Genre: ${genre}`)
    const parts = new Set(
      genre
        .toLowerCase()
        .split(/[,/|&]|\band\b/)
        .map((g) => g.trim())
        .filter(Boolean),
    )
    for (const [key, focus] of Object.entries(GENRE_FOCUS)) {
      if (parts.has(key)) lines.push(focus)
    }
  }
  if (tone) lines.push(`Default tone: ${tone}`)
  // The narrator mode is the more reliable comedy signal than free-text genre —
  // a user who picked Riot said what they want; `genre` is often blank or lists
  // "action, fantasy" for a series that is played entirely for laughs.
  if ((meta.narratorMode || '').trim().toLowerCase() === 'riot') {
    lines.push(
      'Narrator mode: Riot (deadpan comedy). Exaggerated faces, super-deformed reaction shots, ' +
        'and gag framing are PRIMARY facts here — the narrator builds the punchline out of them ' +
        'and cannot see the art. Never compress one to "looks shocked".',
    )
  }
  return lines.join('\n')
}

export interface BatchInfoItem {
  panelId: number
  ocrText: string
  sentWidth: number
  sentHeight: number
  dataUrl: string | null
}

/** Ported from `build_batch_prompt` — porting the exact string layout, not just the meaning. */
export function buildBatchPrompt(
  batchInfo: BatchInfoItem[],
  previousContext: string,
  genreHint: string,
  isChapterOpen: boolean,
): string {
  const n = batchInfo.length
  const firstId = batchInfo[0]?.panelId ?? 0
  const lastId = batchInfo[batchInfo.length - 1]?.panelId ?? 0
  const lines: string[] = [
    `You are processing ${n} panel(s) in sequence (panels ${firstId}–${lastId}). ` +
      'Images follow in this exact order. Maintain continuity across all panels in this batch.',
    '',
  ]

  if (isChapterOpen) {
    lines.push(
      '## New chapter — verify, don\'t assume\n' +
        "This batch opens a new chapter. Do not assume it continues the exact scene, location, " +
        'mood, or character pairing the previous chapter ended on — a chapter can pick up ' +
        'seconds later or jump to a different time, place, or grouping of characters entirely. ' +
        'Base scene and continuity on what these panels actually show, not on how the last ' +
        'chapter left off.\n',
    )
  }
  if (genreHint.trim()) {
    lines.push(`## Series context\n${genreHint.trim()}\n`)
  }
  if (previousContext) {
    lines.push('## Prior panels (resolve ambiguity against these)\n')
    lines.push(`${previousContext.trim()}\n`)
  }
  lines.push('Process each panel below.\n')

  batchInfo.forEach((item, idx) => {
    const pid = item.panelId
    const w = item.sentWidth
    const h = item.sentHeight
    const ocr = item.ocrText.trim() || '(no OCR text)'
    const header = w && h ? `--- Panel ${pid} (${w}x${h}px) ---` : `--- Panel ${pid} ---`
    lines.push(header)
    lines.push(`Local OCR:\n${ocr}`)

    const neighborLines: string[] = []
    if (idx > 0) {
      const prev = batchInfo[idx - 1]
      const prevOcr = (prev.ocrText || '').trim() || '(no OCR text)'
      neighborLines.push(`Previous panel (${prev.panelId}) OCR: ${prevOcr}`)
    } else if (previousContext.trim()) {
      neighborLines.push(`Previous panel: see ## Prior panels above (immediately before panel ${pid}).`)
    }
    if (idx + 1 < batchInfo.length) {
      const next = batchInfo[idx + 1]
      const nextOcr = (next.ocrText || '').trim() || '(no OCR text)'
      neighborLines.push(`Next panel (${next.panelId}) OCR: ${nextOcr}`)
    }
    if (neighborLines.length > 0) {
      lines.push('Adjacent context:')
      lines.push(...neighborLines)
      lines.push('Before writing scene: what changed from the previous panel?')
    }
    lines.push('')
  })

  lines.push('Return JSON matching the schema with one entry per panel.')
  return lines.join('\n')
}
