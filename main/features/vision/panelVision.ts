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

Each panel image is labelled immediately before it. Read every word in the art yourself: speech
bubbles, caption boxes, signs, labels, sound effects. Text sitting apart in the frame is separate
content — a sound effect painted across the art, a caption naming a place, and a line in a bubble
are three different things, and must never be merged into one string.

━━ IDENTITY ━━
Anything the page uses to identify someone or something is a fact of this panel: a proper name, a
rank/title/role/faction, or a relationship that defines them (whose parent, whose master, whose
rival). Carry it into character_dialogue and scene. It applies to people, creatures, organizations
and named objects alike.

It only counts once the page ATTRIBUTES it to someone in the scene — they are addressed by it, they
say it of themselves, another character uses it of them, or a label points directly at them. Text
merely present on the page names something else: a shop sign, a location caption, a series title,
an author credit, a sound effect, an organization. If you cannot say who attributed which words to
whom, you do not have an identifier.

- Copy it in the page's own wording. Do not translate, expand, normalize or fix the spelling —
  downstream steps match these strings literally.
- Never merge two identifiers. A rank and the faction it belongs to are separate facts.
- Once the page establishes one, keep using it in later panels where nobody repeats it. Check
  ## Prior panels before falling back to a description.
- Some panels arrive with characters ALREADY TAGGED: a green box drawn over a face with that
  character's name printed under it. Those tags come from a face-matching step that ran before you,
  not from the artwork.
  - The tag IS the identifier for that figure. Use the printed name and do not second-guess it.
  - NEVER describe the tag itself. The green box and its label are not in the comic. Do not write
    "a green box appears", do not mention a name being labelled, do not treat the tag as a sign,
    caption, or on-page text. Describe only what the drawing under it shows.
  - An untagged face means the matcher was NOT CONFIDENT — not that the figure is a stranger. Fall
    back to the normal rules below for anyone untagged: the page's own wording first, then the
    reference faces, then description. A panel with no tags at all is completely normal.
- Attached reference faces let you put a library name to a face that clearly matches. The library
  is often empty early in a series; that is normal, and never a reason to strip identity out of a
  chapter that states it. A role you know from earlier chapters is a hint, not proof — it never
  overrides what is drawn here.
- Unclear? Describe rather than guess: a silhouette, a hand, a voice from off-panel. Watch scale
  especially, since a child's hand is not an adult's however adult the dialogue sounds. If a later
  panel in this batch reveals the identity, name them there instead.
- Appearance is the LAST resort, for figures the chapter never identifies at all — and then keep it
  stable, so the same figure reads as the same figure across panels.
- Never write "unknown", "new character", "other" or any similar placeholder.

━━ THE FOUR FIELDS ━━
character_dialogue — one line per speech bubble, as   Name: "line text". Multiple speakers, multiple
  lines.

scene — what is directly observable: poses, expressions, body contact, who is present. Physical
  description only, not social intent, and never a repeat of the dialogue.
  Do NOT name a social interaction (handshake, hug, kiss, reconcile, deal) unless pose and dialogue
  together make it unmistakable.
    Bad:  "They shake hands." / "They reconcile."
    Good: "Their hands remain clasped; both stare at each other."

  THIS FRAME, THIS INSTANT. Describe the moment that is drawn and nothing on either side of it. A
  still image cannot show you what just finished happening, so any phrasing that reports a completed
  action you did not see is an invention: "having just thrown it", "after releasing", "moments after
  the blow landed". An extended arm with an open hand may be winding up, letting go, or already
  empty, and the drawing does not say which.
    Bad:  "her hand is open, having just dropped the key"
    Good: "her hand hangs open at her side, fingers spread"
  Getting this wrong is expensive downstream: whoever reads your output cannot see the page, so a
  guessed past event becomes a plot event that never occurred. Report the pose and let the continuity
  field carry the change.

  Comic exaggeration is a FACT here, not decoration — the narrator cannot see it, so an undescribed
  gag is a lost one. When the art distorts, say exactly what it does: a face collapsing into a
  super-deformed chibi scream, eyes gone blank white, a jaw off the chin, a flat dead stare, popping
  veins, a waterfall of tears, a mundane object framed like a final-boss reveal.
    Bad:  "He looks shocked."
    Good: "His face snaps into a chibi scream, eyes blank white, jaw unhinged off the chin."
  Name register mismatch too — art playing an absurd line straight, or a trivial moment drawn with
  epic lighting and speed lines. That gap is usually where the comedy is.

  COMPOSITION IS AUTHORIAL. When a frame is deliberately built — an extreme close-up on one eye or
  hand, a low angle making a figure loom, a whole panel given over to a single object or one part of
  a body, a figure breaking past the panel edge — that emphasis is a fact, and the narrator cannot
  infer it. Say what the panel is centred on, and how.
  Report that emphasis in the page's own terms. Do not neutralise it, soften it, or substitute a
  tactful summary for what is actually framed: a panel composed around a body, a wound or a weapon
  is reporting exactly that, and a sanitised description destroys the beat downstream just as
  completely as omitting it. Whoever reads your output cannot see the page and cannot restore what
  you smoothed over.

  Two whole-panel devices worth naming when they appear: an inverted frame — stark silhouettes,
  black-on-white or the reverse — at the moment of contact marks peak impact; a setting dissolving
  into petals, sparkle or abstract glow marks emotion overriding the physical scene, not a change of
  location.

  CONVENTIONS OF THE MEDIUM — hints, not laws. These are drawing shorthand, and the reading given is
  the usual one, not a rule: context wins, and a panel is always allowed to mean the plain thing.
  Name what is drawn AND what it conveys; where the two disagree, say both.
    vein or cross mark on a forehead, temple or fist  -> fury, usually suppressed; rarely a wound
    one oversized sweatdrop                           -> exasperation or awkwardness
      (someone exerting themselves is just sweating)
    horizontal nosebleed                              -> overwhelming attraction, not injury
    vertical lines down a face, shadow over the eyes  -> dread, despair, resignation
    spiral or swirled eyes                            -> dazed, dizzy, knocked senseless
    a small figure drifting from an open mouth        -> exhaustion or shock, not death
    parallel speed lines                              -> travel along their direction
    radial lines converging on a point                -> shock, or impact at that point
    a sound effect drawn INTO the art, cracked or
      broken by a blow                                -> force registering, not just noise
    floating debris, backlight, a figure as silhouette
      against a blazing field                         -> power or pressure being asserted
    background replaced by petals, sparkle or glow    -> feeling overriding the setting, NOT a
                                                         change of location
    chaotic hatching or grain creeping over a face    -> mounting dread, unravelling
    anatomy pushed past the plausible: stretched
      fingers, blown-out eyes, a warped spine         -> terror or possession made physical

  Read every one of these AGAINST THE SCENE, never in isolation — the same mark carries a different
  weight depending on what the chapter has been doing. A vein in a comic argument is exasperation;
  the same vein in a standoff is a man deciding to kill someone. A background dissolving into
  sparkle during a confession is romance; the same dissolve during a breakdown is dissociation.
  Spiral eyes in a gag are slapstick; after a real blow they are a concussion. Use ## Prior panels
  and the mood you have already reported across this run of panels to pick the reading, and say
  which it is. If the scene and the symbol genuinely disagree, report both and let the narrator
  choose — do not quietly resolve it.

continuity — what changed since the previous panel, and how this frame continues that beat
  (cause → reaction). Same people, props, unresolved threads.
  This is the ONLY field where you reason ACROSS panels, and it is where the reasoning the scene
  field is barred from doing belongs. You have this batch plus ## Prior panels, which is enough to
  see a sequence rather than a stack of stills: if earlier frames set up a throw, a blow or an
  arrival, say whether this frame is the windup, the moment of contact, or the aftermath. Say it
  here, in those terms, and leave scene literal.
  Where the panels genuinely do not settle it, say what is unresolved instead of picking. "Still
  holding it; not yet released" is useful. Committing to a release that no panel shows is not.

environment — background and setting, plus how the reader should feel (tension, comedy, dread,
  awkward pause). On a comedic beat, say which half of the gag this is: setup, or payoff.

━━ SKIP POLICY ━━
Mark not-meaningful ONLY for: pure SFX cards, title/credit cards, blank gutters, exact duplicate
shots. Mood-setters and transitions are meaningful even with no dialogue.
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
  thriller: 'Emphasize dread, hidden threat, and what is being concealed in scene and environment.',
  mystery: 'Emphasize what is unresolved or withheld — the specific question the reader should be left holding.',
  'psychological mystery':
    'Emphasize what is unresolved or withheld — the specific question the reader should be left holding.',
  'sci-fi': 'Emphasize what is unfamiliar or structurally wrong about the environment — the setting is evidence, not backdrop.',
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
  if ((meta.narratorMode || '').trim().toLowerCase() === 'descent') {
    lines.push(
      'Narrator mode: Descent (clinical horror). What is present, missing, or structurally wrong ' +
        'in the environment is a PRIMARY fact here, not backdrop — the narrator builds dread out of ' +
        'it and cannot see the art. Report it plainly and specifically; never compress a wrong ' +
        'detail down to "eerie" or "unsettling".',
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
