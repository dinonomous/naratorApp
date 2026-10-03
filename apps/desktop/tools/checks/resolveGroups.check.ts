/**
 * Self-check for cast resolution's pure halves: the state the model sees, and
 * how its answer is forced back onto the group list. No LLM, no DB.
 *
 * Both fail silently. A state that leaks a group's own name into `namedFaces`
 * hands the model the answer; a reconcile that drops a group leaves it named
 * by nobody and looking resolved.
 */
import assert from 'node:assert/strict'
import { buildResolutionState, reconcileDecisions } from '../../main/features/narration/enrollment/state'
import { isDescriptor } from '../../main/features/cast/prompts'

const facesByPanel = new Map([
  [1, [{ id: 10, name: null }]],
  [
    2,
    [
      { id: 11, name: null },
      { id: 20, name: 'Martha' },
    ],
  ],
  [3, [{ id: 21, name: 'Martha' }]],
  [9, [{ id: 90, name: null }]],
])
const state = buildResolutionState({
  knownCast: [{ name: 'Martha', description: 'Appearance: … | Role: …' }],
  groups: [
    { id: 1, faceIds: [10, 11], panelIndexes: [1, 2] },
    { id: 2, faceIds: [20, 21], panelIndexes: [2, 3] },
  ],
  facesByPanel,
  narrationByPanel: new Map([
    [1, '  She slams the door.  '],
    [2, 'Martha turns.'],
  ]),
  visionByPanel: new Map([[2, { scene: 'A hallway', dialogue: '"Where is she?"' }]]),
})

// Only panels holding a group. Panel 9 has a face but no group, so it is noise.
assert.deepEqual(
  state.panels.map((p) => p.index),
  [1, 2, 3],
)

// Solo panels are where the prose is unambiguous: one face in the panel.
assert.deepEqual(state.groups[0].soloPanels, [1], 'panel 2 holds two faces')
assert.deepEqual(state.groups[1].soloPanels, [3])
assert.deepEqual(
  state.groups.map((g) => g.faceCount),
  [2, 2],
)

// A group never sees its OWN faces' names as co-present. Group 2 owns face 20,
// so panel 2 must not offer "Martha" back to it — that is handing over the
// answer, and co-presence is meant to be an exclusion, not a hint.
const panel2 = state.panels.find((p) => p.index === 2)!
assert.deepEqual(panel2.namedFaces, [], 'the only named face in panel 2 belongs to a group here')
assert.deepEqual(panel2.groupsPresent, [1, 2])

// Text is trimmed and missing vision degrades to empty, never undefined.
assert.equal(state.panels[0].narration, 'She slams the door.')
assert.equal(state.panels[0].scene, '')
assert.equal(panel2.dialogue, '"Where is she?"')

// A group whose panel holds an outsider's name DOES see it.
{
  const s = buildResolutionState({
    knownCast: [],
    groups: [{ id: 7, faceIds: [11], panelIndexes: [2] }],
    facesByPanel,
    narrationByPanel: new Map(),
    visionByPanel: new Map(),
  })
  assert.deepEqual(s.panels[0].namedFaces, ['Martha'])
}

// ── reconcile ──────────────────────────────────────────────────────────────
// Every group gets exactly one decision, in group order. A group the model
// left out defaults to ignore — and a TRUNCATED answer looks exactly like a
// confident "no", which is why resolveChapterGroups warns when the count is short.
{
  const d = reconcileDecisions(state, { decisions: [{ groupId: 2, action: 'name', name: 'Martha', evidence: 'p3' }] })
  assert.deepEqual(
    d.map((x) => x.groupId),
    [1, 2],
  )
  assert.equal(d[0].action, 'ignore', 'a group the model skipped defaults to ignore')
  assert.equal(d[1].action, 'name')
  assert.equal(d[1].name, 'Martha')
}

// A blank name has nothing to apply — ignore, not a member called "".
{
  const d = reconcileDecisions(state, { decisions: [{ groupId: 1, action: 'name', name: '   ' }] })
  assert.equal(d[0].action, 'ignore')
}

// Junk cannot reach the applier: unknown ids dropped, duplicates keep the first.
{
  const d = reconcileDecisions(state, {
    decisions: [
      { groupId: 999, action: 'name', name: 'Ghost' },
      { groupId: 1, action: 'name', name: 'Oz' },
      { groupId: 1, action: 'name', name: 'Someone Else' },
      { groupId: 2, action: 'ignore', name: 'Martha' },
    ],
  })
  assert.equal(d.length, 2, 'unknown group id dropped')
  assert.equal(d[0].name, 'Oz', 'first decision for a group wins')
  assert.equal(d[1].action, 'ignore', 'action ignore wins over a name being present')
}

// The model narrating its verdict into the name field — observed for real.
for (const junk of ['IGNORE,', 'ignore', 'none', 'N/A', 'scenery'])
  assert.equal(isDescriptor(junk), true, `"${junk}" must never become a cast member`)

// A malformed answer must not throw — the whole chapter defers instead.
for (const raw of [{}, { decisions: null }, { decisions: 'nope' }] as { decisions?: unknown }[]) {
  const d = reconcileDecisions(state, raw)
  assert.equal(d.length, 2)
  assert.ok(d.every((x) => x.action === 'ignore'))
}

console.log('resolveGroups.check.ts OK')
