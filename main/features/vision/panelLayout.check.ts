/**
 * Self-check for the vision request layout.
 *
 * Run (from the repo root):
 *
 *   npx tsc main/features/vision/panelLayout.check.ts --outDir node_modules/.cache/layout-check \
 *     --module commonjs --target es2022 --moduleResolution node \
 *     --esModuleInterop --skipLibCheck && node node_modules/.cache/layout-check/panelLayout.check.js
 *
 * The invariant here is adjacency, and it is invisible in any type: every panel
 * image must sit immediately behind the text part naming its panel_id, and the
 * reference faces must be fenced off from the panel stream.
 *
 * This is worth a test because the old layout type-checked perfectly and was
 * wrong. It sent one text blob holding every `--- Panel N ---` header, then the
 * face images, then the panel images, leaving the mapping purely positional.
 * Measured on the-mafia-nanny-legacy ch.1 (panels 17/25/28/65, seven face refs
 * attached): minimax-m3 described the reference FACES as panel 17 and shifted
 * every real panel down one slot, returning wrong text for every panel. With
 * the layout below it returned all four correctly. Gemini was unaffected either
 * way — it resolves the positional mapping on its own — which is exactly why
 * the bug went unnoticed and why nothing but an explicit check will catch a
 * regression.
 */
import assert from 'node:assert/strict'
import {
  PANEL_VISION_SYSTEM,
  buildBatchParts,
  buildFaceRefParts,
  type BatchInfoItem,
} from './panelVision'

const img = (n: number) => `data:image/png;base64,PANEL${n}`
const panels: BatchInfoItem[] = [17, 25, 28].map((panelId) => ({
  panelId,
  sentWidth: 512,
  sentHeight: 400,
  dataUrl: img(panelId),
}))

// ── panel labels bind to their own image ────────────────────────────────────
const parts = buildBatchParts(panels, '', 'Genre: drama', false)
for (const p of panels) {
  const labelAt = parts.findIndex(
    (x) => x.type === 'text' && x.text.includes(`--- Panel ${p.panelId} `),
  )
  assert.ok(labelAt >= 0, `panel ${p.panelId} must be labelled`)
  const next = parts[labelAt + 1]
  assert.equal(next?.type, 'image_url', `panel ${p.panelId}'s image must be the NEXT part`)
  assert.equal(
    next.type === 'image_url' ? next.image_url.url : '',
    p.dataUrl,
    `panel ${p.panelId}'s label must be followed by ITS OWN image, not another panel's`,
  )
}

// Images appear in panel order and none is orphaned.
const urls = parts.flatMap((x) => (x.type === 'image_url' ? [x.image_url.url] : []))
assert.deepEqual(urls, panels.map((p) => p.dataUrl), 'exactly the panel images, in order')

// A panel whose crop failed contributes no image and must not shift the rest.
const withGap = buildBatchParts(
  [panels[0], { ...panels[1], dataUrl: null }, panels[2]],
  '',
  '',
  false,
)
assert.deepEqual(
  withGap.flatMap((x) => (x.type === 'image_url' ? [x.image_url.url] : [])),
  [img(17), img(28)],
  'a missing crop drops only its own image',
)
const gapLabel = withGap.findIndex((x) => x.type === 'text' && x.text.includes('--- Panel 25 '))
const after = withGap[gapLabel + 1]
assert.ok(
  after?.type === 'text',
  'panel 25 has no image, so the next part must be panel 28\'s label — never panel 28\'s image',
)

// ── reference faces are fenced ──────────────────────────────────────────────
const faces = buildFaceRefParts([
  { name: 'davina', dataUrl: 'data:image/png;base64,FACE1' },
  { name: 'bremerton', dataUrl: 'data:image/png;base64,FACE2' },
])
assert.ok(faces.length > 0)
const faceText = faces.filter((x) => x.type === 'text').map((x) => (x.type === 'text' ? x.text : '')).join('\n')
assert.ok(faceText.includes('NOT story panels'), 'faces must be declared not-panels')
assert.ok(faceText.includes('never give'), 'faces must be barred from taking a panel_id')
assert.ok(faceText.includes('END OF REFERENCE FACES'), 'the face block must be closed')
// Each face image is named right before it, same adjacency rule as panels.
for (const [name, url] of [['davina', 'FACE1'], ['bremerton', 'FACE2']] as const) {
  const at = faces.findIndex((x) => x.type === 'text' && x.text.includes(`[reference face: ${name}]`))
  assert.ok(at >= 0, `${name} must be labelled`)
  const nxt = faces[at + 1]
  assert.ok(nxt?.type === 'image_url' && nxt.image_url.url.endsWith(url), `${name}'s image must follow its label`)
}
assert.deepEqual(buildFaceRefParts([]), [], 'no faces means no fence at all')

// ── the prompt must not re-grow the rules it was trimmed of ─────────────────
// 46% of the old prompt was IDENTITY, restated across seven overlapping blocks,
// plus three rules the model cannot act on at all. Consolidating cut it 37%
// (1,667 -> 1,053 tokens) with no behaviour change on a same-model A/B.
for (const dead of [
  // no tool, no side effect: it cannot register anything, ever
  'register, save, or invent',
  // the schema types these fields as string; native structured output enforces it
  'nested JSON',
  // now expressed structurally by the per-panel labels above
  'sent in reading order',
  // We send ONE pre-cropped panel per label. The model never sees a page, so
  // gutter colour, border weight, bleeds, aspect-ratio pacing and reading
  // direction are unobservable from its input — rules about them are pure noise.
  // ("blank gutters" in the skip policy is a different thing: a crop that landed
  // on empty space, which the chunker really does produce.)
  'aspect ratio',
  'panel border',
  'reading direction',
  // Absolutes like "a sweatdrop is never perspiration" are wrong: a character
  // pedalling hard genuinely sweats, and the current prompt already reads these
  // symbols contextually ("an angry, vein-popping symbol", "nervous, sweat
  // drops visible"). Encoding the table would break the cases that work.
  'never perspiration',
])
  assert.ok(!PANEL_VISION_SYSTEM.includes(dead), `dead rule reinstated: "${dead}"`)

// The live rules the consolidation had to preserve. Each traces to a real
// observed failure, so losing one silently is the risk worth pinning.
for (const live of [
  'ATTRIBUTES it to someone in the scene', // Jaha Lee, lifted off an inn sign
  'Never merge two identifiers',           // "Officer of Shining Light Demonic Cult"
  "page's own wording",                    // downstream matches these literally
  'LAST resort',                           // clothing labels instead of names
  'placeholder',                           // "unknown" / "new character"
  'Comic exaggeration is a FACT',          // gag panels the narrator cannot see
  'COMPOSITION IS AUTHORIAL',              // deliberate framing the narrator cannot infer
  'Do not neutralise it',                  // vision must not sanitise at the source
  'CONVENTIONS OF THE MEDIUM',             // portability: don't rely on one model's prior
  'AGAINST THE SCENE',                     // a symbol reads differently by running mood
])
  assert.ok(PANEL_VISION_SYSTEM.includes(live), `live rule lost: "${live}"`)

// The convention glossary must stay HINTS. Stated as absolutes it breaks real
// panels — the corpus holds a character pedalling hard with "sweat visible",
// which is literal perspiration, and "a sweatdrop is never perspiration" would
// corrupt exactly that row. The hedge is what makes the glossary safe to carry,
// so it is pinned separately from the glossary merely being present.
assert.ok(
  PANEL_VISION_SYSTEM.includes('hints, not laws') && PANEL_VISION_SYSTEM.includes('context wins'),
  'the convention glossary must remain contextual, never absolute',
)

console.log('panelLayout.check.ts: all assertions passed')
