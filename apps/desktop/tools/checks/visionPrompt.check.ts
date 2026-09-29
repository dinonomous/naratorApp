/**
 * PANEL_VISION_SYSTEM content pins. Every live rule traces to an observed
 * failure and every dead rule to something the model cannot act on, so either
 * one changing silently is what this file exists to catch.
 */
import assert from 'node:assert/strict'
import { PANEL_VISION_SYSTEM } from '../../main/features/vision/panelVision'

// We send ONE pre-cropped panel per label, so page-level properties are
// unobservable from the model's input and rules about them are pure noise.
// ("blank gutters" in the skip policy is different: a crop that landed on
// empty space, which the chunker really does produce.)
for (const dead of [
  'register, save, or invent', // no tool, no side effect: it cannot register anything
  'nested JSON', // structured output enforces the field types
  'sent in reading order', // now expressed structurally by the per-panel labels
  'aspect ratio',
  'panel border',
  'reading direction',
  // Absolutes break real panels: a character pedalling hard genuinely sweats.
  'never perspiration',
])
  assert.ok(!PANEL_VISION_SYSTEM.includes(dead), `dead rule reinstated: "${dead}"`)

// Ordered as the prompt is: dialogue attribution first, because that is what
// models actually fail at (0-1% accuracy in the literature; 89 of 90 speaker
// labels in tools/baselines/run-aug23.json were appearance descriptors, and the one
// real name was lifted off an inn sign).
for (const live of [
  // dialogue + identity
  'WHO IS SPEAKING', // the attribution ladder itself
  "bubble's tail", // tail geometry is how a speaker is resolved
  'inner thought', // a tailless box is not speech
  'Narrator:', // a caption box is not a character speaking
  'ATTRIBUTES it to someone in the scene', // Jaha Lee, lifted off an inn sign
  'Never merge two identifiers', // "Officer of Shining Light Demonic Cult"
  'as the page gives them', // downstream matches these strings literally
  'Romanise', // the one edit allowed to a name; output stays English
  'is not a label', // bare "a man"/"unknown" must never become a speaker
  'translate it faithfully', // non-English pages, no invention
  // text is never described as text
  'THE EVENT, NOT THE TEXT', // "the sound effect suggests motion" reached the video
  'never mention them', // the castId tags are not in the comic
  // scene
  'BUILT AROUND', // composition organizes the field, it is not a footnote
  'EXPRESSION IS A FACT', // expression yes, appearance inventory no
  'Do not neutralise it', // vision must not sanitise at the source
  'touching whom', // contact is the beat of most quiet panels
  'Never report a finished', // mid-use objects: decide from neighbours or say unsettled
  'STYLIZATION IS CONTENT', // don't rely on one model's prior
  'AGAINST THE SCENE', // a symbol reads differently by running mood
  'THIS FRAME, THIS INSTANT', // 2 of 119 panels narrated an action the frame cannot show
  'ONLY FIELD THAT REASONS ACROSS PANELS', // cross-panel reasoning lives in the continuity field
  'ACROSS THE WHOLE BATCH', // a name revealed in panel 12 applies to panel 3
  // batches run concurrently; the seam panel sees the previous batch's last panel as an image
  'labelled CONTEXT',
  'Never return an entry for it',
  'never attribute its\ndialogue', // its bubbles must not leak onto this batch's first panel
])
  assert.ok(PANEL_VISION_SYSTEM.includes(live), `live rule lost: "${live}"`)

// Batches no longer see each other's OUTPUT (that forced them to run in order),
// so a rule pointing at it would send the model looking for a block that is never there.
assert.ok(!PANEL_VISION_SYSTEM.includes('Prior panels'), 'dead rule reinstated: "## Prior panels"')

// The dialogue-format block must never read as the reply's shape. When it ended
// the prompt as a run of bare example lines, minimax returned `[]` after 1,487
// reasoning tokens — the tail primes the output shape.
assert.ok(
  PANEL_VISION_SYSTEM.includes('NOT the shape of your reply'),
  'the character_dialogue format must be scoped to the field, not the reply',
)

// The glossary must stay hints. As absolutes it corrupts real rows — the corpus
// holds a character pedalling hard with "sweat visible", literal perspiration.
assert.ok(
  PANEL_VISION_SYSTEM.includes('hints, not laws') && PANEL_VISION_SYSTEM.includes('context wins'),
  'the convention glossary must remain contextual, never absolute',
)


// Speaker attribution turns on the bubble TAIL, and the measured failure was
// the tail losing to proximity: a bubble level with a taller figure's head
// while its tail reached down to the shorter speaker beside them. Three
// different vision models made that same swap on the same panel, so the rule
// has to say the tail WINS, not merely that it exists.
assert.ok(/TAIL OVERRIDES EVERY OTHER CUE/.test(PANEL_VISION_SYSTEM), 'the tail must be stated as overriding')
assert.ok(
  /cannot make out a tail[\s\S]{0,120}step 3/.test(PANEL_VISION_SYSTEM),
  'an unreadable tail must fall through the ladder, never back to proximity',
)

console.log('visionPrompt.check.ts: all assertions passed')
