/**
 * Name tags (main/features/narration/tags.ts, plan 18, in git history).
 *
 * Every failure here reaches the viewer's ears: a brace the TTS reads out, a tag cut in half across two
 * panels, a description where the name was already known.
 */
import assert from 'node:assert/strict'
import { braceSpans, collectTags, groupLabels, parseTags, renderBareTags, renderTags } from '../../main/features/narration/tags'
import { splitIntoSegments, joinSegments, tagFacts } from '../../main/features/narration/prompts/narration'

const template = '{#3|the scarred man} slams the door. Later, {#3} and {n1|the cloaked figure} argue; { #3 } leaves.'

assert.deepEqual(parseTags(template), [
  { id: '#3', description: 'the scarred man' },
  { id: '#3', description: '' },
  { id: 'n1', description: 'the cloaked figure' },
  { id: '#3', description: '' },
])
assert.deepEqual(
  [...collectTags([template, '{#7}'])],
  [
    ['#3', 'the scarred man'],
    ['n1', 'the cloaked figure'],
    ['#7', ''],
  ],
)

const tags = collectTags([template])
const lookup = (names: Record<string, string>) => (id: string) => ({ name: names[id] ?? null, description: tags.get(id) })

// Nothing decided: descriptions, capitalised only where they open a sentence.
assert.equal(
  renderTags(template, lookup({})),
  'The scarred man slams the door. Later, the scarred man and the cloaked figure argue; the scarred man leaves.',
)
// Decided: the name everywhere, bare mentions included.
assert.equal(
  renderTags(template, lookup({ '#3': 'Darius' })),
  'Darius slams the door. Later, Darius and the cloaked figure argue; Darius leaves.',
)
// After a quote too.
assert.equal(renderTags('"{n1|the girl} runs."', lookup({})), '"The girl runs."')
// A tag nobody described still never reaches the TTS as a brace; a name the model wrapped in braces is unwrapped.
assert.equal(
  renderTags('{#9} waits. {Rhea} nods.', () => undefined),
  'Someone waits. Rhea nods.',
)
// No tags: unchanged.
assert.equal(
  renderTags('Plain text.', () => undefined),
  'Plain text.',
)

// The splitter never cuts inside a tag — "before" and the comma are boundaries outside one.
const prose = '{n1|the man before the gate, scarred} waits. He turns, and {#2|the girl} runs.'
assert.deepEqual(braceSpans(prose).length, 2)
const segments = splitIntoSegments(prose)
for (const seg of segments) {
  const open = (seg.match(/\{/g) ?? []).length
  const close = (seg.match(/\}/g) ?? []).length
  assert.equal(open, close, `segment split a tag: ${JSON.stringify(seg)}`)
}
assert.equal(joinSegments(segments, 1, segments.length), prose)

assert.deepEqual(
  [...groupLabels([40, 12, 33])],
  [
    [12, '#1'],
    [33, '#2'],
    [40, '#3'],
  ],
)

// Vision's #N reaches the narrator already in tag form; an existing tag and an issue-number-like word are left alone.
assert.equal(
  tagFacts('#5: "THAT\'LL BE 2,200 WON." #5 scans it; {#7} watches; item#3'),
  '{#5}: "THAT\'LL BE 2,200 WON." {#5} scans it; {#7} watches; item#3',
)

// Rendering substitutes identities without rewriting intentional repetitions.
assert.equal(
  renderTags('She brought {#1|the mage she sponsors}, Viankel, a fifth-circle outcast.', lookup({ '#1': 'Viankel' })),
  'She brought Viankel, Viankel, a fifth-circle outcast.',
)
assert.equal(renderTags('Alan, {#1|the boy} Pallatio waves.', lookup({ '#1': 'Alan' })), 'Alan, Alan Pallatio waves.')
assert.equal(renderTags('{#1|the mage}, Viankel, nods.', lookup({})), 'The mage, Viankel, nods.', 'undecided: the appositive stays')
assert.equal(renderTags('{#1} met Viankelson.', lookup({ '#1': 'Viankel' })), 'Viankel met Viankelson.', 'whole words only')

// Vision's bare #N (the Shorts brief): the decided name, else the description (capitalised at a sentence start)
const byTag = (id: string) =>
  ({ '#8': { name: null, description: 'the scarred man' }, '#2': { name: 'Alan', description: 'a boy' } })[id as '#8']
assert.equal(renderBareTags('#8 sits alone at a desk. He nods at #2.', byTag), 'The scarred man sits alone at a desk. He nods at Alan.')
assert.equal(renderBareTags('A hand reaches out.', byTag), 'A hand reaches out.')

console.log('nameTags.check.ts OK')

assert.equal(renderTags('{#2|the mage} opens the door.', byTag), 'Alan opens the door.')
assert.equal(renderTags('{#2}, Alan! Listen!', byTag), 'Alan, Alan! Listen!')
