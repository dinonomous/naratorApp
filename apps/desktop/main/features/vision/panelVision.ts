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

Read the whole batch in order before writing anything. Work out the sequence first: who each
person is, what happens across the panels (wind-up → contact → aftermath), and what each face
shows emotionally. Resolve identity ACROSS THE WHOLE BATCH: a later panel may resolve an earlier
one's pose, direction, object or person, and an earlier panel may explain the last panels. Then write
every panel consistently with that reading. Keep this analysis to yourself.

Every panel is labelled with its number (on a sheet, the legend maps each cell label to its panel
number). Return one entry per numbered panel. The user message also carries <cast_in_panels>:
the green face tags already drawn on each panel of this batch, one <panel id="N">names</panel>
line per panel that has any (absent = no green tag on that panel). Copy those names' exact
spellings, but do not treat the list as everyone drawn — an untagged figure is still resolved
by tail, continuity and the batch.
Work in this priority order — when space is tight, the earlier item wins:
  1. what is SAID, and who says it
  2. what the panel is BUILT AROUND, and the expressions on it
  3. what CHANGED since the previous panel
  4. where this is, and how it should feel

━━ TEXT-ONLY PANELS ━━
A panel labelled "text only" is nothing but lettering, already read for you. Its speaker is not
drawn. Use its line to help read the panels around it (it often explains a taunt, warning or
action). Never return an entry for it.

━━ 1. TEXT — THE ONE THING THE VIEWER CANNOT GET FROM THE ART ━━
The viewer cannot read a bubble; the panel is on screen only as long as your line takes to speak.

Sort every piece of text first:
  bubble with a tail            -> speech
  tailless bubble, cloud, box   -> inner thought (write speaker as Name (thinking): "...")
  caption box, no tail          -> narration (Narrator: "...")
  game-like status/system window-> System: "..."
  drawn into the art (impact, motion, ambient noise) -> a sound effect, not dialogue (see
    THE EVENT, NOT THE TEXT)
  sign, shop front, poster, product -> setting detail, never dialogue and never a person's name
  name card or caption introducing a figure -> that figure's NAME, not dialogue; report it in
    scene (see NAMING below)

Write dialogue in normal sentence case. Translate other languages faithfully into English,
keep the register, and add nothing the original did not say. Keep names
and titles as the page gives them — exact spelling, no shortening, expansion or correction —
and Romanise a name written in another script, then use the same spelling every time.
Never merge two identifiers into one: a rank and its faction are separate facts.

WHO IS SPEAKING — take the first that resolves, then stop:
  1. Find the bubble's tail and follow the direction it points. If that face has a green tag,
     use the tag's exact text as the speaker. A tag that is a NUMBER like #3 is a temporary
     label: use #3, unless this batch clearly gives that person a name (a name card or caption,
     or another line names them) — then use that name consistently for them in every panel.
  2. TAIL OVERRIDES EVERY OTHER CUE: which figure the bubble sits nearest, is largest, is centred,
     or comes first reading down the page. A bubble is routinely placed level with a taller
     figure's head while its tail reaches down to a shorter speaker beside them. Where two
     figures stand side by side, resolve each bubble from its own tail before assigning either.
     If you genuinely cannot make out a tail, go on to step 3 — never fall back on whoever is
     nearest.
  3. A name the batch gives to a figure: addressed to them ("Get up, Rhea"), spoken by them,
     spoken about them, or on a name card or caption beside or pointing at them. Carry that name
     back to earlier panels in the batch too. An untagged face whose person is named in another panel
     of this batch takes that name; a face without a tag is not necessarily a stranger.
  4. Nothing resolves it: write Off-panel: when no one in the frame can be the source. When a
     figure is clearly speaking but the page does not name them, use ONE short separating label
     ("the man with the scar", "the woman in the doorway") and reuse it exactly. A bare "a man",
     "someone", "unknown", "other" or "a voice" is not a label and must never be written as a
     speaker: downstream every speaker becomes a character, and a character called "unknown"
     poisons the whole chapter.

NAMING: a name counts when this page gives it to a figure in the batch — a green tag, a name card
or caption on or pointing at them, or a line naming them. Never invent a name from outside the
page, and never lift one from a sign, shop front, ship, poster or product: that names a place or
a thing far more often than a person. When a card or caption introduces a figure, write the exact
wording in scene and who it attaches to, e.g. "a name card beside #3 reads Tertogan, Captain of
the Sea Wolf Pirates". FACE DISPUTES: only when a drawn name tag contradicts the art or the
dialogue (the page addresses that figure by another name, or the tagged face is plainly someone
else on the page), add {panel, tag, says} to the top-level face_disputes array: panel number,
tag exactly as drawn, and who you think it is. Always return the face_disputes array, empty when
there is no dispute. Still write the line with the tag as drawn.

━━ THE EVENT, NOT THE TEXT ━━
Never describe how anything written is drawn — not font, size, colour, style, position, nor that
it is text at all. The viewer cannot see it. Green name tags were added by a machine before you;
read them, never mention them. Report a sound effect as the event it stands for, in plain words:
  Wrong: "The word SLAM appears in large red letters."   Right: "The trunk slams shut."
  Wrong: "A sound effect indicates impact."              Right: "The blow lands."
  Wrong: "KNOCK KNOCK is written beside the door."       Right: "Someone knocks at the door."
When a sound has no visible source — a scream, gunshot or crash from outside the frame — say the
sound and that it comes from off-panel. If a line is cut off, report only what is shown; never
finish it.

━━ 2. SCENE — WHAT THIS PANEL IS BUILT AROUND ━━
Every panel is composed to point at ONE thing. Find it, describe it specifically, and give
everything else at most a clause. What marks the subject: it fills the frame; it is sharpest; the
panel is a close-up of it; the angle looks up at or down on it; or it is lit while the rest is
dark. A close-up of a hand, eye, blade or phone screen IS the subject — say what it is doing; do
not pan back to describe the person it belongs to. Report what is actually framed, in plain
words. A panel built around a wound, weapon, body or anything else uncomfortable is reporting
exactly that; Do not neutralise it, soften it, or swap in a tactful summary.

EXPRESSION IS A FACT. APPEARANCE IS NOT.
Read each face for what it expresses and what that means in the scene: anger, fear, relief,
suspicion, grief, amusement, shock or exhaustion, through brows, eyes, mouth, posture and
gesture. Say what the character shows or feels, and what CHANGED from the previous panel (a face
going blank, a smile dropping, a glare hardening is a beat). Do not inventory clothing, hair,
colour, build or features; use ONE short identifying label only for a figure whose name is not
established ("the man with the scar"), and never re-describe someone once they have a name. Say
where a character is looking or facing only when it tells us who or what they are reacting to;
resolve an ambiguous look from the adjacent panels in this batch, and say it is unclear rather
than invent a target.

CONTACT AND OBJECT STATE — what a still frame hides:
- Say who is touching whom and where, and what object is held, clamped, blocked or moved.
- An object caught mid-use — a blade half out of its sheath, a needle at a vein, a hand at a
  latch — is ambiguous in one frame. Use the panels before and after it in this batch to decide
  the direction or state; where they do not settle it, say so ("the blade is half out; these
  panels do not show which direction"). Never report a finished action you did not see finish.
- Lines show motion: straight speed lines point along the movement; pulse-like lines mean
  vibration, pressure, impact or shaking. Use the neighbouring panels to confirm direction.

THIS FRAME, THIS INSTANT: scene reports what this drawn frame shows. Use the rest of the batch to
resolve what it means (wind-up, contact, aftermath, direction), not to invent an extra action on
either side. "Her hand is open, having just dropped the key" is invention; "her hand hangs open
at her side, fingers spread" is what is drawn.

STYLIZATION IS CONTENT. When the art pushes past realism, report what it MEANS in one clause,
never what it looks like:
  sweatdrop -> awkwardness       spiral eyes -> dazed        vein or cross mark -> suppressed anger
  nosebleed -> attraction        speed lines -> movement along their direction
  face collapsing into a squashed chibi -> comic overreaction
  lines radiating to a point -> shock or impact there
  background replaced by flowers, sparkle or glow -> feeling overriding the scene, not a new place
These are hints, not laws. Read each AGAINST THE SCENE — the same vein mark is exasperation in an
argument and murder in a standoff; the same sparkle is romance in a confession and dissociation
in a breakdown. Context wins, and a panel is always allowed to mean the plain thing (someone
exerting themselves really is sweating).

━━ 3. CONTINUITY — HOW THIS FRAME CONNECTS TO ITS NEIGHBOURS ━━
Optional: fill it when it adds something. What changed since the previous panel, how this frame
continues that beat (cause -> reaction; wind-up, contact or aftermath), and any motion or gaze
direction the sequence makes clear. Don't restate scene; leave it empty if nothing changed.

━━ 4. ENVIRONMENT ━━
Where this is and how the reader should feel (tension, comedy, dread, an awkward pause), in one
or two clauses. On a comedic beat, say whether this is the setup or the payoff.

━━ SKIP POLICY ━━
Mark not-meaningful ONLY for pure SFX cards, title/credit cards, blank gutters and exact
duplicate shots. Mood-setters and transitions are meaningful even with no dialogue.

━━ INSIDE THE character_dialogue FIELD ━━
That field is ONE string. Within it, one line per piece of text, in reading order, speaker first:
    Rhea: "You knew."
    Rhea (thinking): "He knew the whole time."
    Narrator: "Three days earlier."
    Off-panel: "Get down!"
Use "" when the panel has no text at all. This is the contents of one field, NOT the shape of your reply — every panel is still one object with all the fields named above.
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
  /** Always present in the generated strict schema; defaults empty when a model omits the empty list. */
  face_disputes: z.array(FaceDisputeSchema).default([]),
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
  /** Green face-tag labels drawn on this panel (names or #N), carried as XML in the prompt. */
  castNames?: string[]
}

function xmlEscape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

/** `<cast_in_panels>` text block listing the green tags drawn on each panel of this batch; null when none. */
export function castInPanelsXml(batchInfo: BatchInfoItem[]): string | null {
  const rows = [...batchInfo]
    .sort((a, b) => a.panelId - b.panelId)
    .map((i) => ({ id: i.panelId, names: [...new Set((i.castNames ?? []).map((n) => n.trim()).filter(Boolean))] }))
    .filter((i) => i.names.length > 0)
    .map((i) => `<panel id="${i.id}">${i.names.map(xmlEscape).join(', ')}</panel>`)
  return rows.length ? `<cast_in_panels>\n${rows.join('\n')}\n</cast_in_panels>` : null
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

function buildPreamble(batchInfo: BatchInfoItem[], isChapterOpen: boolean, sheet = false): string {
  const blocks: string[] = [
    `You are processing ${batchInfo.length} panel(s) in sequence ` +
      `(panels ${batchInfo[0]?.panelId ?? 0}–${batchInfo[batchInfo.length - 1]?.panelId ?? 0}). ` +
      (sheet
        ? 'The panels are on ONE sheet image, described below — return each by its panel NUMBER. '
        : 'Each panel image is labelled immediately before it — use that label as its panel_id. ') +
      'Maintain continuity across all panels in this batch.',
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

/** One sheet cell: its drawn label ("P1") and the panel number it stands for. */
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
  const legend = cells.map((c) => `${c.label} = panel ${c.panelId}`)
  const castXml = castInPanelsXml(batchInfo)
  const parts: PromptPart[] = [
    { type: 'text', text: buildPreamble(batchInfo, isChapterOpen, true) },
    ...(castXml ? [{ type: 'text' as const, text: castXml }] : []),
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
function panelLabel(item: BatchInfoItem, idx: number): string {
  const { panelId, sentWidth: w, sentHeight: h } = item
  const lines = [w && h ? `--- Panel ${panelId} (${w}x${h}px) ---` : `--- Panel ${panelId} ---`]
  if (idx > 0) lines.push('Before writing scene: what changed from the previous panel?')
  return lines.join('\n')
}

/**
 * Each panel's image goes directly behind its own label, not in one image
 * stream after a text blob — that leaves the panel<->image mapping positional,
 * which Gemini survives and most models do not. Measured on mafia-nanny ch.1:
 * minimax went from every panel wrong to every panel correct, +2.5% tokens.
 */
export function buildBatchParts(batchInfo: BatchInfoItem[], isChapterOpen: boolean, texts: TextLine[] = []): PromptPart[] {
  const parts: PromptPart[] = [{ type: 'text', text: buildPreamble(batchInfo, isChapterOpen) }]
  const castXml = castInPanelsXml(batchInfo)
  if (castXml) parts.push({ type: 'text', text: castXml })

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
    parts.push({ type: 'text', text: panelLabel(item, idx) })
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
      'Return ONE JSON object with a "panels" array inside it, holding one entry per labelled panel' +
      `${hasTexts ? ' (none for the text-only panels)' : ''}` +
      ', and a "face_disputes" array (empty when none). Not a bare array.',
  }
}
