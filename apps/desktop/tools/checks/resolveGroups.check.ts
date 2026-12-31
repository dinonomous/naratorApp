/**
 * Self-check for cast resolution's pure halves: the state the model sees, and
 * how its answer is forced back onto the group list. No LLM, no DB.
 *
 * Both fail silently. A state that leaks a group's own name into `namedFaces`
 * hands the model the answer; a reconcile that drops a group leaves it named
 * by nobody and looking resolved.
 */
import assert from 'node:assert/strict'
import { acceptDecisions, buildResolutionState, reconcileDecisions } from '../../main/features/narration/enrollment/state'
import { isDescriptor } from '../../main/features/cast/prompts'
import { buildResolveGroupsPrompt, RESOLVE_GROUPS_SYSTEM, RESOLVE_GROUPS_TAIL } from '../../main/features/narration/enrollment/prompts'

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
    { id: 1, tag: '#1', faceIds: [10, 11], panelIndexes: [1, 2] },
    { id: 2, tag: '#2', faceIds: [20, 21], panelIndexes: [2, 3] },
  ],
  facesByPanel,
  narrationByPanel: new Map([
    [1, '  She slams the door.  '],
    [2, 'Martha turns.'],
  ]),
  visionByPanel: new Map([[2, { scene: 'A hallway', dialogue: '"Where is she?"' }]]),
})

// Only panels holding a group. Panel 9 has a face but no group here, so it is noise.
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
assert.deepEqual(panel2.namedFacesByGroup, { '#1': ['Martha'], '#2': [] }, 'a manual tag protects the other group, never itself')
assert.deepEqual(panel2.groupsPresent, ['#1', '#2'], 'the model knows people by their tag')

// Text is trimmed and missing vision degrades to empty, never undefined.
assert.equal(state.panels[0].narration, 'She slams the door.')
assert.equal(state.panels[0].scene, '')
assert.equal(panel2.dialogue, '"Where is she?"')

// A group whose panel holds an outsider's name DOES see it.
{
  const s = buildResolutionState({
    knownCast: [],
    groups: [{ id: 7, tag: '#1', faceIds: [11], panelIndexes: [2] }],
    facesByPanel,
    narrationByPanel: new Map(),
    visionByPanel: new Map(),
  })
  assert.deepEqual(s.panels[0].namedFacesByGroup, { '#1': ['Martha'] })
}

// Every expected identity needs an explicit decision; missing output must not become ignored state.
const complete = [
  { tag: '#1', action: 'ignore' },
  { tag: '#2', action: 'name', name: 'Martha', evidence: 'p3' },
]
const decisions = reconcileDecisions(state, { decisions: complete })
assert.deepEqual(
  decisions.map((d) => d.action),
  ['ignore', 'name'],
)
for (const list of [[], complete.slice(1), [...complete, complete[0]], [...complete, { tag: '#99', action: 'ignore' }]]) {
  assert.throws(() => reconcileDecisions(state, { decisions: list }))
}
for (const replacement of [
  { tag: '#1', action: 'name', name: ' ' },
  { tag: '#1', action: 'ask', candidates: ['Rhea', 'Mara'] },
])
  assert.throws(() => reconcileDecisions(state, { decisions: [replacement, ...complete.slice(1)] }))
for (const raw of [{}, { decisions: null }, { decisions: 'nope' }]) assert.throws(() => reconcileDecisions(state, raw))
{
  const accept = acceptDecisions(state)
  assert.equal(accept({ decisions: complete }), true)
  assert.equal(accept({ decisions: complete.slice(1) }), false, 'missing tag goes back through the retry path')
  assert.equal(accept({ decisions: [...complete, complete[0]] }), false, 'duplicate tag goes back through the retry path')
}
for (const junk of ['IGNORE,', 'ignore', 'none', 'N/A', 'scenery']) assert.equal(isDescriptor(junk), true)
// The call's messages (plan 33 O1): the rules are the SYSTEM message, the chapter is tagged data, and the completeness
// rule a truncated answer breaks is restated LAST. Before this the constant was named _SYSTEM but sent inside the
// user text, ahead of the data.
{
  const built = buildResolveGroupsPrompt(state)
  assert.equal(built.system, RESOLVE_GROUPS_SYSTEM, 'the rules go as the system message')
  assert.ok(!built.user.includes(RESOLVE_GROUPS_SYSTEM), 'the rules are not repeated in the user message')
  assert.ok(built.user.startsWith(`<chapter>\n${JSON.stringify(state, null, 1)}\n</chapter>`), 'the chapter is tagged data')
  assert.ok(built.user.trimEnd().endsWith(RESOLVE_GROUPS_TAIL), 'the tail must be LAST: anything after it defeats the point')
}
console.log('resolveGroups.check.ts OK')
