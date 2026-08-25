/**
 * Self-check for panelMarkers.ts — the one genuinely new failure mode the
 * `<n>` prose format introduces over the old JSON chunk array.
 *
 * Run (same convention as riot.check.ts/warmth.check.ts):
 *
 *   npx tsc main/features/narration/panelMarkers.check.ts --outDir node_modules/.cache/panel-markers-check \
 *     --module commonjs --target es2022 --moduleResolution node \
 *     --esModuleInterop --skipLibCheck && node node_modules/.cache/panel-markers-check/panelMarkers.check.js
 */
import assert from 'node:assert/strict'
import { parsePanelMarkers, toNarrationByPanel } from './panelMarkers'

// 1. Well-formed parse.
{
  const text = '<1>Raphael corners Wiz in the corridor.<2>His stare doesn\'t waver.'
  const { panels, droppedIds } = parsePanelMarkers(text, new Set([1, 2, 3]))
  assert.deepEqual(panels, [
    { panelId: 1, narration: 'Raphael corners Wiz in the corridor.' },
    { panelId: 2, narration: "His stare doesn't waver." },
  ])
  assert.deepEqual(droppedIds, [])
}

// 2. Missing marker => that panel is simply absent from `panels` — the caller
//    (toNarrationByPanel) is what turns "absent" into "" (skip).
{
  const text = '<1>Only panel one gets a line.'
  const { panels } = parsePanelMarkers(text, new Set([1, 2, 3]))
  assert.equal(panels.length, 1)
  assert.equal(panels[0].panelId, 1)

  const byPanel = toNarrationByPanel(text, [1, 2, 3])
  assert.equal(byPanel.get(1), 'Only panel one gets a line.')
  assert.equal(byPanel.get(2), '', 'unmentioned panel 2 must default to empty (skip)')
  assert.equal(byPanel.get(3), '', 'unmentioned panel 3 must default to empty (skip)')
}

// 3. Out-of-order ids — the model doesn't have to narrate in ascending order,
//    output is still sorted by panelId.
{
  const text = '<3>Third thing happens first in the telling.<1>Then we flash back.'
  const { panels } = parsePanelMarkers(text, new Set([1, 2, 3]))
  assert.deepEqual(
    panels.map((p) => p.panelId),
    [1, 3],
    'output must be sorted by panelId regardless of mention order',
  )
}

// 4. Duplicate id — last mention wins (a model self-correcting mid-completion).
{
  const text = '<1>Wrong draft of the line.<1>Corrected line for panel one.'
  const { panels } = parsePanelMarkers(text, new Set([1]))
  assert.equal(panels.length, 1)
  assert.equal(panels[0].narration, 'Corrected line for panel one.')
}

// 5. Id outside the batch — hallucinated/misremembered, dropped and reported,
//    never silently merged into the result.
{
  const text = '<1>Real panel.<99>Panel that was never in this batch.'
  const { panels, droppedIds } = parsePanelMarkers(text, new Set([1, 2]))
  assert.deepEqual(
    panels.map((p) => p.panelId),
    [1],
  )
  assert.deepEqual(droppedIds, [99])
}

// 6. Prose before the first marker — a preamble belongs to no panel, discarded.
{
  const text = "Here's how the scene opens. <1>The actual panel line."
  const { panels } = parsePanelMarkers(text, new Set([1]))
  assert.equal(panels.length, 1)
  assert.equal(panels[0].narration, 'The actual panel line.')
}

// 7. Zero markers — a full batch failure (mirrors the old draftNode's
//    "Failed narration batch" empty-chunks fallback), not a crash.
{
  const { panels, droppedIds } = parsePanelMarkers('The model forgot to tag anything at all.', new Set([1, 2]))
  assert.deepEqual(panels, [])
  assert.deepEqual(droppedIds, [])

  const byPanel = toNarrationByPanel('no markers here', [1, 2])
  assert.equal(byPanel.get(1), '')
  assert.equal(byPanel.get(2), '')
}

console.log('panelMarkers.check.ts: all assertions passed')
