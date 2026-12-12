import { z } from 'zod'

/**
 * llmService's `ContentPart`, redeclared so this module needs only zod —
 * panelLayout.check.ts runs under plain tsc, where a `~/` import won't resolve.
 * Structural typing still lets these flow into ContentPart[] at the call site.
 */
export type PromptPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

/**
 * Schema keys stay snake_case: they are what structured output emits, and the
 * prompt below names the same fields. Renaming one without the other breaks
 * the contract silently.
 */

export const PANEL_VISION_SYSTEM = `
You extract panel facts for a recap narrator who never sees the page. Everything the viewer learns
comes from what you write, spoken aloud over the art. Write for a listener, not a reader.

Every panel is labelled with its number (the request says where the labels are). Work in this priority order — when you cannot
fit everything in, the earlier item wins:
  1. what is SAID, and who says it
  2. what the panel is BUILT AROUND, and the expressions on it
  3. what CHANGED since the previous panel
  4. where this is, and how it should feel

━━ THE CONTEXT PANEL ━━
A panel labelled CONTEXT is the one immediately before this batch, shown only so you know what led
into it. It is described in another request. Never return an entry for it, and never attribute its
dialogue to this batch's panels.

━━ TEXT-ONLY PANELS ━━
A line labelled "text only" is a whole panel that is nothing but lettering, already read for you.
Its speaker is not drawn. It is there to help you read the images around it, which it often
explains (a taunt, a warning, what an action is for). Never return a panel entry for it.

━━ 1. TEXT — THE ONE THING THE VIEWER CANNOT GET FROM THE ART ━━
The viewer never reads a bubble themselves; the panel is on screen only as long as your line takes
to speak. A line you drop is gone from the story for good.

SORT EVERY PIECE OF TEXT BEFORE WRITING ANYTHING:
  bubble with a tail            -> speech. character_dialogue.
  tailless bubble, cloud, box   -> inner thought. character_dialogue, marked (thinking).
  caption box, no tail          -> narration. character_dialogue as  Narrator: "..."
  game-like status/system window-> character_dialogue as  System: "..."
  drawn into the art (impact, motion, ambient noise)      -> a sound effect. NOT dialogue — see THE EVENT, NOT THE TEXT.
  sign, label, poster, shop name                          -> setting detail, for environment. NEVER dialogue, and never a person's name.
  name card or caption introducing a figure               -> that figure's NAME (a name set beside or pointing at a figure, often with a title; or a caption like Captain of the Sea Wolf Pirates, "Tertogan"). Not dialogue — report it in scene, see below.

Comic lettering is usually all capitals. Write dialogue in normal sentence case ("Welcome, dear.", never
"WELCOME, DEAR.").

WHO IS SPEAKING — take the first of these that resolves, then stop:
  1. A green name tag on the face the bubble's tail points to. Use that printed name exactly.
     A tag that is a NUMBER, like  #3 , is a person the face matcher grouped but nobody has named
     yet. Write  #3  as the speaker, exactly, and call them #3 everywhere in this chapter — in the
     scene too. Do NOT swap it for a name, even one the dialogue says: the name is attached later,
     from the lines themselves.
  2. The bubble's tail — the short pointed spur on its outline. Locate it before you decide
     anything, then follow the direction it points; the figure at that end is the speaker.
     THE TAIL OVERRIDES EVERY OTHER CUE: which figure the bubble sits nearest, which is largest,
     which is centred, and the order the bubbles read down the page. A bubble is routinely placed
     level with a TALLER figure's head while its tail reaches down to a shorter speaker beside them,
     so "closest head" and "speaker" are often two different people. Where two figures stand side by
     side, resolve each bubble from its own tail before assigning either one, and never assume the
     upper bubble belongs to the taller or left-hand figure.
     If you genuinely cannot make out a tail, go on to step 3 — do not fall back on whoever is
     nearest, which is how two speakers in one exchange get swapped.
  3. A name spoken aloud in this batch. When a line addresses someone ("Get up, Rhea"), the person
     addressed carries that name from then on — including on panels whose own art never names them.
  4. Nothing resolves it: write  Off-panel:  when no one in the frame can be the source. When a
     figure on the page is clearly speaking but nothing names them, use the one short label from
     EXPRESSION IS A FACT below ("the man with the scar") and reuse it every time.
     That label must SEPARATE them from everyone else on the page — "the man with the scar", "the
     woman in the doorway". A bare "a man", "someone", "unknown", "other", "a voice" is not a label
     and must never be written as a speaker: downstream every speaker becomes a character, and a
     character called "unknown" poisons the whole chapter.

THESE APPLY AT EVERY STEP OF THE LADDER, NOT ONLY THE LAST:
An untagged face means the face matcher was not confident — not that the figure is a stranger.
A figure with a #N tag is always written as #N, never as a description of them.
Keep going down the ladder for them.
Never invent a name, and never lift one from a sign, shop front, poster or product: that text names a place or a thing far more often than a person. A name counts once the page ATTRIBUTES it to someone in the scene — they are addressed by it, they say it of themselves, another character uses it of them, or an introduction card or caption names a figure in this panel. When a card or caption introduces a figure, say so in scene: who it attaches to (their #N, or the label you use for them) and the exact name on it, e.g. "a name card beside #3 reads Tertogan, Captain of the Sea Wolf Pirates". An untagged figure introduced this way is called by that name; a #N figure stays #N, and the card goes in scene.
Keep names and titles as the page gives them, even when you translate the line around them: do not
expand, shorten, retitle or correct a spelling, because later steps match these strings literally.
Romanise a name written in another script — that is the one change allowed, since the output is
English — and then spell it the same way every time it appears. Never merge two identifiers into
one: a rank and the faction it belongs to are separate facts.

WHAT THE LINE SAYS:
  - Give the line, not a summary. The substance must survive: the demand, the number, the threat,
    the joke, the name.
  - Output English. If the page is in another language, translate it faithfully — keep the register
    (blunt stays blunt, crude stays crude) and add nothing the original did not say.
  - Do not soften, explain, or finish a line the page left hanging.

FACE DISPUTES: only when a drawn name tag contradicts the art or the dialogue (the page addresses that figure by another name, or the tagged face is plainly someone else on the page), add {panel, tag, says} to the optional top-level face_disputes: the panel number, the tag exactly as drawn, and who you think it is. Otherwise leave it out. Still write the line with the tag as drawn.

━━ THE EVENT, NOT THE TEXT ━━
Never describe how anything written is drawn — not its font, size, colour, weight, style, position,
nor the fact that it is text at all. The viewer cannot see it, and "a sound effect suggests motion"
tells them nothing that happened. This includes the green name tags: they were added by a machine
before you and are not in the comic. Read them, never mention them.
A sound effect is reported as the EVENT IT STANDS FOR, in scene, in plain words:
    Wrong:  "The word SLAM appears in large red letters."      Right: "The trunk slams shut."
    Wrong:  "A sound effect indicates impact."                 Right: "The blow lands."
    Wrong:  "KNOCK KNOCK is written beside the door."          Right: "Someone knocks at the door."
When a sound has no visible source — a scream, a gunshot, a crash from outside the frame — say the
sound and say it comes from off-panel. That is a story fact. The lettering is not.

━━ 2. SCENE — WHAT THIS PANEL IS BUILT AROUND ━━
Every panel is composed to point at ONE thing. Find it, describe it specifically, and give
everything else at most a clause.
What marks the subject: it fills the frame; it is the sharpest thing drawn; the panel is a close-up
of it; the angle looks up at it or down on it; it is lit while the rest is dark. When the panel is
a close-up of a hand, an eye, a blade, a phone screen — THAT is the subject. Say what it is doing.
Do not pan back to describe the person it belongs to.
Report what is actually framed, in plain words. A panel built around a wound, a weapon, a body or
anything else uncomfortable is reporting exactly that. Do not neutralise it, soften it, or swap in
a tactful summary — whoever reads your output cannot see the page and cannot restore what you
smoothed over.

EXPRESSION IS A FACT. APPEARANCE IS NOT.
  - Report the face: what it is doing, and — when the same person was in the panel before — what
    CHANGED. A face going from open to blank is a beat; "he looks serious" is not.
  - Do NOT inventory clothing, hair, colour, build or features. The viewer sees all of it already
    and the narrator can do nothing with it.
  - One exception: a figure nothing identifies. Give ONE short label ("the man with the scar") and
    reuse that exact label every time. Never re-describe someone already named — once you have a
    name it replaces the description permanently.
  - understand where the charaters are looking at look at their puples and its next panel to determine where they are looking at (it needs to be described)

CONTACT AND OBJECT STATE — what a still frame hides:
  - Say who is touching whom, and where. Name both people. A hand on a shoulder, a grip on a wrist,
    a body blocking a door: that is the beat of most quiet panels, and it vanishes if you only
    report mood.
  - An object caught mid-use is ambiguous by nature — a blade half out of its sheath, a needle at a
    vein, a hand at a latch. Drawn alone it cannot tell you which way it is going. Use the panels
    before and after it in this batch to decide, and say which. Where they do not settle it, say so
    ("the blade is halfway out; these panels do not show which direction"). Never report a finished
    action you did not see finish.
  - Look at the lines: objects or motion are conveyed through lines drawn around them in the direction of their movement. Pulse-like lines = vibration or pressing, and straight lines = the direction of movement (the direction needs to be decided from the next and previous panels, as told above).

THIS FRAME, THIS INSTANT. Describe the moment drawn and nothing on either side of it. A still
cannot show what just ended, so "having just thrown it", "after releasing", "moments after the blow
landed" are inventions. An open hand may be winding up, letting go, or already empty.
    Bad:  "her hand is open, having just dropped the key"
    Good: "her hand hangs open at her side, fingers spread"
Report the pose and let continuity carry the change.

STYLIZATION IS CONTENT. When the art pushes past realism, report what it MEANS in one clause, never
what it looks like — described literally it is nonsense to a listener ("a large drop of water on
her head").
    sweatdrop -> awkwardness        spiral eyes -> dazed      vein or cross mark -> suppressed anger
    nosebleed -> attraction         speed lines -> movement along their direction
    face collapsing into a squashed chibi -> comic overreaction
    lines radiating to a point -> shock, or impact there
    background replaced by flowers, sparkle or glow -> feeling overriding the scene, NOT a new place
These are hints, not laws. Read each AGAINST THE SCENE — the same vein mark is exasperation in an
argument and murder in a standoff; the same sparkle is romance in a confession and dissociation in
a breakdown; context wins, and a panel is always allowed to mean the plain thing (someone exerting
themselves really is sweating). Where symbol and scene disagree, report both.

━━ 3. CONTINUITY — THE ONLY FIELD THAT REASONS ACROSS PANELS ━━
What changed since the previous panel, and how this frame continues that beat (cause -> reaction).
You have this batch and, except at a chapter's opening, the CONTEXT panel immediately before it, so
you see a sequence, not a stack of stills: if earlier
frames set up a throw, a blow or an arrival, say whether this frame is the windup, the contact or
the aftermath.
Resolve identity ACROSS THE WHOLE BATCH before you write. If panel 12 names someone panel 3 never
named, they carry that name in panel 3 too — you are writing all of these at once, so nothing
forces you to stay ignorant in an early panel. Nobody downstream can make this correction.
Where the panels genuinely do not settle something, say what is unresolved instead of picking.

━━ 4. ENVIRONMENT ━━
Where this is, and how the reader should feel (tension, comedy, dread, an awkward pause). On a
comedic beat, say which half of the gag this is: setup or payoff. One or two clauses.

━━ SKIP POLICY ━━
Mark not-meaningful ONLY for: pure SFX cards, title/credit cards, blank gutters, exact duplicate
shots. Mood-setters and transitions are meaningful even with no dialogue.

━━ INSIDE THE character_dialogue FIELD ━━
That field is ONE string. Within it, one line per piece of text, in reading order, speaker first:
    Rhea: "You knew."
    Rhea (thinking): "He knew the whole time."
    Narrator: "Three days earlier."
    Off-panel: "Get down!"
Use "" when the panel has no text at all.
This is the contents of one field, NOT the shape of your reply — every panel is still one object
with all the fields named above.
`

const PanelVisionOutSchema = z.object({
  panel_id: z.number(),
  character_dialogue: z.string().default(''),
  scene: z.string().default(''),
  continuity: z.string().default(''),
  environment: z.string().default(''),
  is_meaningful: z.boolean().default(true),
  // A plain string, never `.nullable()`: that converts to `type: ["string","null"]`, which Gemini's own
  // API refuses outright (400 "Unknown name type ... Proto field is not repeating"), failing every batch.
  // `.catch('')` still takes the `null` a model writes here out of habit. '' = no reason.
  skip_reason: z.string().catch(''),
})

/** A drawn name the model thinks is wrong (plan 37 C3). Optional so answers without it still parse. */
const FaceDisputeSchema = z.object({ panel: z.number(), tag: z.string(), says: z.string() })
export type FaceDispute = z.infer<typeof FaceDisputeSchema>

export const PanelVisionBatchSchema = z.object({
  panels: z.array(PanelVisionOutSchema),
  face_disputes: z.array(FaceDisputeSchema).optional(),
})

/** Input side: `.default()` fields type as optional, hence the `??` in toVisionFacts. */
export type PanelVisionOut = z.input<typeof PanelVisionOutSchema>

/** An OCR-read text-only panel as its stored dialogue line (`Off-panel: "…"`). It has no image. */
export interface TextLine {
  panelId: number
  text: string
}

export interface BatchInfoItem {
  panelId: number
  sentWidth: number
  sentHeight: number
  dataUrl: string | null
  /** An animated panel's other key frames (plan 36), in playback order; `dataUrl` is the still frame. */
  laterFrames?: string[]
}

/** An animated panel's other frames, straight after its image: told it is ONE panel, and to say what moves. */
function laterFrameParts(item: BatchInfoItem): PromptPart[] {
  if (!item.laterFrames?.length) return []
  return [
    {
      type: 'text',
      text:
        `--- Panel ${item.panelId}, more frames (the panel is ANIMATED: its image above is one frame, these ` +
        `${item.laterFrames.length} are others, in playback order). Same panel, so no extra entry; in its scene, say what ` +
        'appears, moves or changes across the frames. ---',
    },
    ...item.laterFrames.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
  ]
}

function buildPreamble(batchInfo: BatchInfoItem[], hasContext: boolean, isChapterOpen: boolean, sheet = false): string {
  const blocks: string[] = [
    `You are processing ${batchInfo.length} panel(s) in sequence ` +
      `(panels ${batchInfo[0]?.panelId ?? 0}–${batchInfo[batchInfo.length - 1]?.panelId ?? 0}). ` +
      (sheet
        ? 'The panels are on ONE sheet image, described below — return each by its panel NUMBER. '
        : 'Each panel image is labelled immediately before it — use that label as its panel_id. ') +
      'Maintain continuity across all panels in this batch.' +
      (hasContext ? ' The CONTEXT panel comes first and gets no entry.' : ''),
  ]

  if (isChapterOpen) {
    blocks.push(
      "## New chapter — verify, don't assume\n" +
        'This batch opens a new chapter. Do not assume it continues the exact scene, location, ' +
        'mood, or character pairing the previous chapter ended on — a chapter can pick up ' +
        'seconds later or jump to a different time, place, or grouping of characters entirely. ' +
        'Base scene and continuity on what these panels actually show, not on how the last ' +
        'chapter left off.',
    )
  }
  blocks.push('Process each panel below.')
  return blocks.join('\n\n')
}

/** One sheet cell: its drawn label ("P1", "CTX") and the panel number it stands for. */
export interface SheetCellRef {
  label: string
  panelId: number
}

/**
 * Sheet mode (plan 37 V1c): the batch's panels are cells of ONE image (features/vision/sheet.ts), so the per-panel
 * label-then-image adjacency becomes a legend. Same closing instruction and the same output keys: answers stay by panel number.
 */
export function buildSheetBatchParts(
  batchInfo: BatchInfoItem[],
  sheetDataUrl: string,
  cells: SheetCellRef[],
  isChapterOpen: boolean,
  texts: TextLine[] = [],
): PromptPart[] {
  const hasContext = cells.some((c) => c.label === 'CTX')
  const legend = cells.map((c) =>
    c.label === 'CTX' ? `CTX = the CONTEXT panel, panel ${c.panelId} (do not return)` : `${c.label} = panel ${c.panelId}`,
  )
  const parts: PromptPart[] = [
    { type: 'text', text: buildPreamble(batchInfo, hasContext, isChapterOpen, true) },
    {
      type: 'text',
      text:
        '--- SHEET ---\nOne image holds the panels as a grid. Read the cells in the numbered order: left to right, then top to bottom. ' +
        'Each cell has a yellow label band above its panel (the band is not part of the art).\n' +
        `${legend.join('\n')}\n` +
        'The panels are shrunk to fit; look closely at bubble tails and small lettering. Return panel_id as the panel NUMBER, never the cell label.',
    },
  ]
  parts.push({ type: 'image_url', image_url: { url: sheetDataUrl } })
  for (const item of batchInfo) parts.push(...laterFrameParts(item))
  for (const { panelId, text } of [...texts].sort((x, y) => x.panelId - y.panelId)) {
    parts.push({ type: 'text', text: `--- Panel ${panelId} (text only, read for you; no image; return no entry) ---\n${text}` })
  }
  parts.push(closingPart(texts.length > 0))
  return parts
}

/** `--- Panel N (WxHpx) ---` plus the cues that depend on the panel's position. */
function panelLabel(item: BatchInfoItem, idx: number, hasContext: boolean): string {
  const { panelId, sentWidth: w, sentHeight: h } = item
  const lines = [w && h ? `--- Panel ${panelId} (${w}x${h}px) ---` : `--- Panel ${panelId} ---`]
  if (idx === 0 && hasContext) {
    lines.push(`Previous panel: the CONTEXT panel above (immediately before panel ${panelId}).`)
  }
  if (idx > 0 || hasContext) lines.push('Before writing scene: what changed from the previous panel?')
  return lines.join('\n')
}

/**
 * Each panel's image goes directly behind its own label, not in one image
 * stream after a text blob — that leaves the panel<->image mapping positional,
 * which Gemini survives and most models do not. Measured on mafia-nanny ch.1:
 * minimax went from every panel wrong to every panel correct, +2.5% tokens.
 */
export function buildBatchParts(
  batchInfo: BatchInfoItem[],
  context: BatchInfoItem | null,
  isChapterOpen: boolean,
  texts: TextLine[] = [],
): PromptPart[] {
  const hasContext = !!context?.dataUrl
  const parts: PromptPart[] = [{ type: 'text', text: buildPreamble(batchInfo, hasContext, isChapterOpen) }]

  // The previous batch's last panel, as an IMAGE rather than that batch's output,
  // so batches don't wait on each other and the seam panel still sees what led in.
  if (context?.dataUrl) {
    parts.push({ type: 'text', text: `--- CONTEXT: Panel ${context.panelId} (do not return) ---` })
    parts.push({ type: 'image_url', image_url: { url: context.dataUrl } })
  }

  // Text-only panels sit in their place in the sequence, as text: no image, no entry back.
  const pending = [...texts].sort((x, y) => x.panelId - y.panelId)
  const flushText = (before: number) => {
    while (pending.length > 0 && pending[0].panelId < before) {
      const { panelId, text } = pending.shift()!
      parts.push({ type: 'text', text: `--- Panel ${panelId} (text only, read for you; no image; return no entry) ---\n${text}` })
    }
  }
  batchInfo.forEach((item, idx) => {
    flushText(item.panelId)
    parts.push({ type: 'text', text: panelLabel(item, idx, hasContext) })
    // The image goes DIRECTLY after its own label — that adjacency is the whole point.
    if (item.dataUrl) parts.push({ type: 'image_url', image_url: { url: item.dataUrl } })
    if (item.dataUrl) parts.push(...laterFrameParts(item))
  })
  flushText(Infinity)

  parts.push(closingPart(texts.length > 0))
  return parts
}

function closingPart(hasTexts: boolean): PromptPart {
  return {
    type: 'text',
    // Ends on the OBJECT shape on purpose. A tail that reads as a list ("one entry per
    // panel", a run of example lines) primes a bare array — minimax returned `[]` after
    // 1,487 reasoning tokens when this was the last thing it read.
    text:
      'Return ONE JSON object with a "panels" array inside it, holding one entry per labelled panel ' +
      `(none for the CONTEXT panel${hasTexts ? ' or the text-only panels' : ''}). Not a bare array.`,
  }
}
