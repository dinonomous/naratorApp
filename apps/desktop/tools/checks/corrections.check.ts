/**
 * Plan 37 M1: a model's cast corrections apply only with a quote from the chapter (corrections.ts).
 *   pnpm check
 */
import assert from 'node:assert/strict'
import { toJsonSchema } from '@langchain/core/utils/json_schema'
import { evidenceHolds, planCorrections } from '../../main/features/narration/memory/corrections'
import { chapterMemorySchema } from '../../main/features/narration/memory/prompt'

const text = 'Panel 3: “Gabriel, put the gun down,” she says.\nThe man in the suit   bows.'
const members = [
  { id: 1, name: 'Mr. Angelini', aliases: ['the boss'] },
  { id: 2, name: 'Davina', aliases: [] },
]

// Evidence: case, whitespace and quote style are ignored; an empty quote is never evidence.
assert.ok(evidenceHolds('GABRIEL, put the gun down', text))
assert.ok(evidenceHolds(`"Gabriel, put the gun down,"`, text))
assert.ok(evidenceHolds('the man in the suit bows', text))
assert.ok(!evidenceHolds('Gabriel Angelini', text))
assert.ok(!evidenceHolds('  ', text))

// A name correction with evidence renames and keeps the old name as an alias source.
const ok = planCorrections([{ member: 'mr. angelini', name: ' Gabriel ', evidence: 'Gabriel, put the gun down' }], members, text)
assert.deepEqual(ok.actions, [{ kind: 'rename', id: 1, name: 'Gabriel', oldName: 'Mr. Angelini' }])
assert.equal(ok.dropped.length, 0)

// No evidence in the chapter, unknown member, empty name, a name another member owns: all dropped.
const bad = planCorrections(
  [
    { member: 'Mr. Angelini', name: 'Gabriel', evidence: 'invented quote' },
    { member: 'Nobody', description: 'x', evidence: 'Gabriel, put the gun down' },
    { member: 'Davina', name: '  ', evidence: 'Gabriel, put the gun down' },
    { member: 'Davina', name: 'Mr. Angelini', evidence: 'Gabriel, put the gun down' },
    { member: 'Davina', evidence: 'Gabriel, put the gun down' },
  ],
  members,
  text,
)
assert.deepEqual(bad.actions, [])
assert.deepEqual(
  bad.dropped.map((d) => d.reason),
  [
    'evidence is not in this chapter',
    'unknown member',
    'empty name',
    '"Mr. Angelini" already belongs to Mr. Angelini',
    'nothing to change',
  ],
)

// A description replaces; an alias finds the member; the old name resolves after an earlier rename in the same batch.
const two = planCorrections(
  [
    { member: 'the boss', name: 'Gabriel', description: ' Mafia don ', evidence: 'put the gun down' },
    { member: 'Mr. Angelini', description: 'Again', evidence: 'put the gun down' },
  ],
  members,
  text,
)
assert.deepEqual(two.actions, [
  { kind: 'rename', id: 1, name: 'Gabriel', oldName: 'Mr. Angelini' },
  { kind: 'describe', id: 1, description: 'Mafia don' },
  { kind: 'describe', id: 1, description: 'Again' },
])

// The memory schema must be accepted by both Gemini (no nullable type arrays) and strict OpenAI/OpenCode schemas.
assert.doesNotMatch(JSON.stringify(toJsonSchema(chapterMemorySchema)), /"type":\s*\[[^\]]*"null"/)

console.log('corrections.check: ok')
