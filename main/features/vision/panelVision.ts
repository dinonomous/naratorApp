import { z } from 'zod'

/**
 * Structurally identical to llmService's `ContentPart`, declared here rather
 * than imported so this module keeps zod as its only dependency. The colocated
 * panelLayout.check.ts runs under plain `tsc` with no path mapping, and a `~/`
 * import makes it unresolvable — see the standalone-check rule in CLAUDE.md.
 * Structural typing means these still flow into ContentPart[] at the call site.
 */
export type PromptPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

/**
 * Ported from `app/prompts/panel_vision.py`. Field names in the zod schema
 * stay snake_case (`panel_id`, `character_dialogue`, ...) on purpose, even
 * though that's not the usual TS convention — the schema shape is what tells
 * Gemini's structured output what keys to produce, and `PANEL_VISION_SYSTEM`
 * below describes the output fields by these exact names. Renaming them here
 * without renaming the prompt would silently change the contract.
 */

export const PANEL_VISION_SYSTEM = `You extract panel facts for a manga recap narrator. The narrator is blind — they only know what you write.

You receive N panel images in reading order within each batch. Read every word in the art yourself:
speech bubbles, caption boxes, signs, labels and sound effects. Where text sits in the frame, and
which figure it belongs to, is part of what you are reading — a sound effect painted across the art,
a caption naming a place, and a line in a bubble are separate things even when they are near each
other, and must never be run together into one string.

Character Reference Library (text list + attached face images in list order):
- READ-ONLY: use these names when a face clearly matches.
- Do NOT register, save, or invent new permanent cast entries.
- NEVER use: "unknown", "unknown 1", "new character", "other", or similar placeholders.

IDENTITY COMES FROM THE PAGE, NOT ONLY FROM THE LIBRARY.
The library is often EMPTY, especially early in a series. That is normal, and it is never a reason to
strip identity out of a chapter that states it.

Any word the page uses to identify an entity — a proper name, a social standing (rank, title, role,
faction), or a relationship that defines who someone is (whose parent, whose master, whose rival) —
is a FACT of this panel. Carry it into character_dialogue and scene, whether or not the library
lists that entity. This applies to anyone or anything the story treats as significant: people,
creatures, organizations, and named objects alike.

An identifier only counts once the page ATTRIBUTES it to someone in the scene: they are addressed by
it, they state it of themselves, another character uses it of them, or a label points directly at
them. Text that is merely present on the page is not a personal identifier — a shop or building
sign, a location caption, a chapter or series title, an author credit or watermark, a sound effect,
and the name of an organization all name something other than the person standing near them. If you
cannot say who on the page attributed the words to whom, you do not have an identifier yet.

Never staple two identifiers together, and never attach an organization's name to a person's title
as though it were one string. A rank and the faction that rank belongs to are separate facts.

Never replace an identifier the page gave you with a description of how something looks. Appearance
is the LAST resort, used only where the chapter has supplied no identifier at all — and even then,
keep it stable so the same figure reads as the same figure across panels.

Copy identifiers in the page's own wording. Do not translate, expand, normalize, or tidy the
spelling: downstream steps match these strings literally against the chapter's text.

Once the page establishes an identifier, keep using it in later panels where nobody repeats it —
check ## Prior panels before falling back to a description.

An identifier is the one thing the narrator cannot recover on its own. Discard it and every later
chapter has to guess at that entity again.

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
  sentWidth: number
  sentHeight: number
  dataUrl: string | null
}

/**
 * Builds the batch as interleaved content parts rather than one text blob
 * followed by a run of images.
 *
 * The old layout put every `--- Panel N ---` header inside a single leading
 * text part and then appended the reference faces and the panel images as one
 * undifferentiated image stream, so the panel<->image mapping was purely
 * positional. Gemini reconstructs that on its own; most models do not. minimax
 * described the seven reference FACES as the content of the first panel and
 * shifted every real panel down by one, and llama/mimo produced similar
 * misalignment — which reads as "that model can't do vision" when the actual
 * problem was ours.
 *
 * Measured on the-mafia-nanny-legacy ch.1 panels 17/25/28/65 with seven face
 * refs attached: minimax went from every panel wrong to every panel correct,
 * Gemini was unchanged (already correct), and the labels cost +2.5% input
 * tokens. So this is free insurance for the current model and a prerequisite
 * for using any other.
 */
export function buildBatchParts(
  batchInfo: BatchInfoItem[],
  previousContext: string,
  genreHint: string,
  isChapterOpen: boolean,
): PromptPart[] {
  const n = batchInfo.length
  const firstId = batchInfo[0]?.panelId ?? 0
  const lastId = batchInfo[batchInfo.length - 1]?.panelId ?? 0
  const preamble: string[] = [
    `You are processing ${n} panel(s) in sequence (panels ${firstId}–${lastId}). ` +
      'Each panel image is labelled immediately before it — use that label as its panel_id. ' +
      'Maintain continuity across all panels in this batch.',
    '',
  ]

  if (isChapterOpen) {
    preamble.push(
      '## New chapter — verify, don\'t assume\n' +
        "This batch opens a new chapter. Do not assume it continues the exact scene, location, " +
        'mood, or character pairing the previous chapter ended on — a chapter can pick up ' +
        'seconds later or jump to a different time, place, or grouping of characters entirely. ' +
        'Base scene and continuity on what these panels actually show, not on how the last ' +
        'chapter left off.\n',
    )
  }
  if (genreHint.trim()) preamble.push(`## Series context\n${genreHint.trim()}\n`)
  if (previousContext) {
    preamble.push('## Prior panels (resolve ambiguity against these)\n')
    preamble.push(`${previousContext.trim()}\n`)
  }
  preamble.push('Process each panel below.')

  const parts: PromptPart[] = [{ type: 'text', text: preamble.join('\n') }]

  batchInfo.forEach((item, idx) => {
    const { panelId: pid, sentWidth: w, sentHeight: h } = item
    const label = [w && h ? `--- Panel ${pid} (${w}x${h}px) ---` : `--- Panel ${pid} ---`]
    if (idx === 0 && previousContext.trim()) {
      label.push(`Previous panel: see ## Prior panels above (immediately before panel ${pid}).`)
    }
    if (idx > 0) label.push('Before writing scene: what changed from the previous panel?')
    parts.push({ type: 'text', text: label.join('\n') })
    // The image goes DIRECTLY after its own label — that adjacency is the whole point.
    if (item.dataUrl) parts.push({ type: 'image_url', image_url: { url: item.dataUrl } })
  })

  parts.push({ type: 'text', text: 'Return JSON matching the schema with one entry per panel.' })
  return parts
}

/**
 * Fences the character reference images so they cannot be mistaken for story
 * panels. Without the fence they arrive as bare images in the same stream as
 * the panels, which is how minimax ended up describing them as panel content.
 */
export function buildFaceRefParts(faces: { name: string; dataUrl: string }[]): PromptPart[] {
  if (faces.length === 0) return []
  const parts: PromptPart[] = [
    {
      type: 'text',
      text:
        `=== ${faces.length} REFERENCE FACE(S) FOLLOW ===\n` +
        'These are cropped reference portraits, NOT story panels. Never describe them, never give ' +
        'one a panel_id, and never treat one as part of the scene. They exist only so you can put ' +
        'a name to a face when one clearly matches.',
    },
  ]
  for (const f of faces) {
    parts.push({ type: 'text', text: `[reference face: ${f.name}]` })
    parts.push({ type: 'image_url', image_url: { url: f.dataUrl } })
  }
  parts.push({ type: 'text', text: '=== END OF REFERENCE FACES. The story panels follow. ===' })
  return parts
}
