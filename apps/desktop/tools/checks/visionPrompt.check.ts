/**
 * PANEL_VISION_SYSTEM content pins. Every live rule traces to an observed
 * failure and every dead rule to something the model cannot act on, so either
 * one changing silently is what this file exists to catch.
 */
import assert from 'node:assert/strict'
import {
  PANEL_VISION_SYSTEM,
  PanelVisionBatchSchema,
  buildBatchParts,
  castInPanelsXml,
  type BatchInfoItem,
} from '../../main/features/vision/panelVision'

const flat = PANEL_VISION_SYSTEM.replace(/\s+/g, ' ')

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
  // Removed strict/obsolete rules: page-given names are allowed, and emotion replaced gaze anatomy.
  'Do NOT swap it for a name',
  'A figure with a #N tag is always written as #N',
  'puples',
  'pupils',
  'charaters',
  // Unboxed-speaker fallback rule was tested and removed (ch92 A/B: worse line coverage, no continuity gain).
  'drawn figure with NO green box',
  'Off-panel (thinking):',
])
  assert.ok(!PANEL_VISION_SYSTEM.includes(dead), `dead rule reinstated: "${dead}"`)

for (const live of [
  'WHO IS SPEAKING',
  "bubble's tail",
  'inner thought',
  'Narrator:',
  'a name counts when this page gives it to a figure',
  'Never merge two identifiers',
  'as the page gives them',
  'Romanise',
  'is not a label',
  'Translate other languages faithfully into English',
  'THE EVENT, NOT THE TEXT',
  'never mention them',
  'BUILT AROUND',
  'EXPRESSION IS A FACT',
  'Do not neutralise it',
  'touching whom',
  'Never report a finished',
  'STYLIZATION IS CONTENT',
  'AGAINST THE SCENE',
  'THIS FRAME, THIS INSTANT',
  '3. CONTINUITY',
  'ACROSS THE WHOLE BATCH',
  'unless this batch clearly gives that person a name',
  'An untagged face whose person is named in another panel',
  'a face without a tag is not necessarily a stranger',
  'Read each face for what it expresses',
  'anger, fear, relief',
  'Read the whole batch in order before writing anything',
  // unboxed drawn speakers + safe fallbacks
  // structured cast names carried in the user message
  '<cast_in_panels>',
  '<panel id="N">names</panel>',
])
  assert.ok(flat.includes(live), `live rule lost: "${live}"`)

assert.ok(!PANEL_VISION_SYSTEM.includes('Prior panels'), 'dead rule reinstated: "## Prior panels"')
assert.ok(
  PANEL_VISION_SYSTEM.includes('NOT the shape of your reply'),
  'the character_dialogue format must be scoped to the field, not the reply',
)
assert.ok(
  PANEL_VISION_SYSTEM.includes('hints, not laws') && PANEL_VISION_SYSTEM.includes('Context wins'),
  'the convention glossary must remain contextual, never absolute',
)
assert.ok(/TAIL OVERRIDES EVERY OTHER CUE/.test(PANEL_VISION_SYSTEM), 'the tail must be stated as overriding')
assert.ok(
  /cannot make out a tail[\s\S]{0,120}step 3/.test(PANEL_VISION_SYSTEM),
  'an unreadable tail must fall through the ladder, never back to proximity',
)
assert.ok(
  flat.includes('Optional: fill it when it adds something') && flat.includes('leave it empty if nothing changed'),
  'continuity must stay optional',
)

// <cast_in_panels> XML: only tagged panels, exact names, escaped, and positioned before panel labels.
const items: BatchInfoItem[] = [
  { panelId: 1, sentWidth: 1, sentHeight: 1, dataUrl: 'a', castNames: ['Gabriele Angelini', 'antony'] },
  { panelId: 2, sentWidth: 1, sentHeight: 1, dataUrl: 'b', castNames: [] },
]
const xml = castInPanelsXml(items)
assert.ok(
  xml?.includes('<cast_in_panels>') && xml.includes('<panel id="1">Gabriele Angelini, antony</panel>'),
  'cast XML lists the panel tags',
)
assert.ok(!xml?.includes('<panel id="2">'), 'panels with no tag are absent from the cast XML')
assert.equal(
  castInPanelsXml([{ panelId: 3, sentWidth: 1, sentHeight: 1, dataUrl: null, castNames: ['A & B', '<X>'] }]),
  '<cast_in_panels>\n<panel id="3">A &amp; B, &lt;X&gt;</panel>\n</cast_in_panels>',
  'cast names must be XML-escaped',
)
const parts = buildBatchParts(items, false)
const xmlAt = parts.findIndex((p) => p.type === 'text' && p.text.includes('<cast_in_panels>'))
assert.ok(
  xmlAt >= 0 && parts.findIndex((p) => p.type === 'text' && p.text.includes('--- Panel 1')) > xmlAt,
  'cast XML precedes the panel images',
)

// A valid panel answer that omits the optional empty disputes list still parses.
assert.deepEqual(PanelVisionBatchSchema.parse({ panels: [{ panel_id: 1 }] }).face_disputes, [])
assert.deepEqual(PanelVisionBatchSchema.parse({ panels: [], face_disputes: [{ panel: 1, tag: '#2', says: 'Rhea' }] }).face_disputes, [
  { panel: 1, tag: '#2', says: 'Rhea' },
])

const words = PANEL_VISION_SYSTEM.trim().split(/\s+/).length
assert.ok(words < 2000, `prompt grew back to bloat: ${words} words (trimmed rewrite target < 2000)`)

console.log('visionPrompt.check.ts: all assertions passed')
