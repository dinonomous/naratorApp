/**
 * buildBatchParts layout: every panel's image must sit directly behind its own
 * label. Leaving the mapping positional is what made minimax describe the
 * reference faces as panel 1 and shift every real panel down by one.
 */
import assert from 'node:assert/strict'
import { buildBatchParts, type BatchInfoItem } from '../../main/features/vision/panelVision'

const img = (n: number) => `data:image/png;base64,PANEL${n}`
const panels: BatchInfoItem[] = [17, 25, 28].map((panelId) => ({
  panelId,
  sentWidth: 512,
  sentHeight: 400,
  dataUrl: img(panelId),
}))

const parts = buildBatchParts(panels, null, false)
for (const p of panels) {
  const labelAt = parts.findIndex((x) => x.type === 'text' && x.text.includes(`--- Panel ${p.panelId} `))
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
assert.deepEqual(
  parts.flatMap((x) => (x.type === 'image_url' ? [x.image_url.url] : [])),
  panels.map((p) => p.dataUrl),
  'exactly the panel images, in order',
)

// A panel whose crop failed contributes no image and must not shift the rest.
const withGap = buildBatchParts([panels[0], { ...panels[1], dataUrl: null }, panels[2]], null, false)
assert.deepEqual(
  withGap.flatMap((x) => (x.type === 'image_url' ? [x.image_url.url] : [])),
  [img(17), img(28)],
  'a missing crop drops only its own image',
)
const gapLabel = withGap.findIndex((x) => x.type === 'text' && x.text.includes('--- Panel 25 '))
assert.ok(
  withGap[gapLabel + 1]?.type === 'text',
  "panel 25 has no image, so the next part must be panel 28's label — never panel 28's image",
)

// The CONTEXT panel (previous batch's last) comes before every real panel,
// its label directly followed by its own image, and it is never numbered as
// a panel to return.
const ctxPanel: BatchInfoItem = { panelId: 16, sentWidth: 512, sentHeight: 400, dataUrl: img(16) }
const withCtx = buildBatchParts(panels, ctxPanel, false)
const ctxLabel = withCtx.findIndex((x) => x.type === 'text' && x.text.startsWith('--- CONTEXT: Panel 16 '))
assert.ok(ctxLabel >= 0, 'the context panel must be labelled CONTEXT')
const ctxNext = withCtx[ctxLabel + 1]
assert.ok(ctxNext?.type === 'image_url' && ctxNext.image_url.url === img(16), 'CONTEXT label -> its own image')
const firstReal = withCtx.findIndex((x) => x.type === 'text' && x.text.includes('--- Panel 17 '))
assert.ok(ctxLabel < firstReal, 'CONTEXT comes before the first real panel')
assert.ok(
  !withCtx.some((x) => x.type === 'text' && x.text.includes('--- Panel 16 ')),
  'the context panel must never get a returnable label',
)
assert.ok(
  withCtx[firstReal].type === 'text' && withCtx[firstReal].text.includes('CONTEXT panel above'),
  'the first real panel points back at the CONTEXT panel',
)
// A context whose crop failed is simply absent: no label, and panel 17 is not told to look back at it.
const noCtx = buildBatchParts(panels, { ...ctxPanel, dataUrl: null }, false)
assert.ok(!noCtx.some((x) => x.type === 'text' && x.text.startsWith('--- CONTEXT')), 'no image, no CONTEXT label')
assert.ok(!noCtx.some((x) => x.type === 'text' && x.text.includes('CONTEXT panel above')), 'no dangling look-back')

// The last part is what the model reads last, so it has to name the OBJECT shape.
const closing = parts[parts.length - 1]
assert.ok(
  closing.type === 'text' && /ONE JSON object/.test(closing.text) && /Not a bare array/.test(closing.text),
  'the batch must close on the object shape, never on a list-flavoured instruction',
)

console.log('panelLayout.check.ts: all assertions passed')
