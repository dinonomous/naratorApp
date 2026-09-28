/**
 * Self-check for the chatty-reply JSON extractor.
 */
import assert from 'node:assert/strict'
import { z } from 'zod'
import { describeSchemaViolation, extractJson, jsonObjectCandidates } from '../../main/shared/llm/jsonExtract'

const Panel = z.object({
  panel_id: z.number(),
  scene: z.string().default(''),
  skip_reason: z.string().nullable().default(null),
})
const Batch = z.object({ panels: z.array(Panel) })

const valid = '{"panels":[{"panel_id":1,"scene":"a door opens","skip_reason":null}]}'

// 1. The plain case still works.
assert.equal(extractJson(Batch, valid)?.panels[0].panel_id, 1)

// 2. The regression that started this: a brace in the model's preamble. The old
//    greedy match ran from that "{" to the last "}" in the reply and parsed
//    nothing; the scanner steps over it and finds the real object.
const withPreamble = `I need to emit {panel_id, scene} for each panel. Here it is:\n${valid}`
assert.equal(extractJson(Batch, withPreamble)?.panels.length, 1, 'stray brace in prose must not swallow the object')

// 3. Reasoning models wrap their working in <think>, often with JSON inside it
//    that is deliberately WRONG — taking that one would persist bad facts.
const withThink = `<think>Maybe {"panels":"a string"} works? No, panels is an array.</think>\n${valid}`
assert.equal(extractJson(Batch, withThink)?.panels[0].scene, 'a door opens', 'must not take the think-block draft')

// 4. Markdown fences, with and without a language tag.
assert.equal(extractJson(Batch, '```json\n' + valid + '\n```')?.panels.length, 1)
assert.equal(extractJson(Batch, '```\n' + valid + '\n```')?.panels.length, 1)

// 5. A smaller unrelated object BEFORE the real one — this is why the loop
//    validates rather than stopping at the first thing that merely parses.
assert.equal(extractJson(Batch, `{"status":"ok"}\n${valid}`)?.panels.length, 1)

// 6. Braces inside string values must not end the object early, escaped quotes
//    included. A scene description containing "}" is not exotic.
const braceInString = '{"panels":[{"panel_id":2,"scene":"he says \\"} the end\\" and {leaves}","skip_reason":null}]}'
assert.equal(extractJson(Batch, braceInString)?.panels[0].panel_id, 2, 'string contents must not close the object')

// 7. Truncated output (the completion ran out mid-object) returns null rather
//    than throwing — the caller's repair path depends on getting null back.
assert.equal(extractJson(Batch, '{"panels":[{"panel_id":1,'), null)
assert.equal(extractJson(Batch, 'no json here at all'), null)
assert.equal(extractJson(Batch, ''), null)

// 8. The scanner yields outermost objects only, non-overlapping — nested
//    objects must not be re-emitted as separate candidates.
assert.deepEqual([...jsonObjectCandidates('{"a":{"b":1}} tail {"c":2}')], ['{"a":{"b":1}}', '{"c":2}'])

// ── describeSchemaViolation ────────────────────────────────────────────────
// The repair call is only as good as what it is told went wrong. Each case
// below is a reply shape seen in the mafia-nanny ch.17/18 logs, and the three
// failure kinds must stay distinguishable — they need different fixes.

// 9. The exact failure that cost three full image batches: a bare `[]` where an
//    object was required. Naming the top-level shape is the whole point; the
//    old message ("did not match the required JSON schema") could not.
const bareArray = describeSchemaViolation(Batch, '[]')
assert.match(bareArray, /JSON array/, 'a bare array must be named as an array')
assert.match(bareArray, /object/, 'and must say an object was required')

// 10. Empty content — the completion went entirely to reasoning tokens. This is
//     NOT a shape bug and must not be described as one, or the repair call is
//     asked to fix structure that was never emitted.
assert.match(describeSchemaViolation(Batch, ''), /empty/i)
assert.match(describeSchemaViolation(Batch, '   \n  '), /empty/i)
assert.doesNotMatch(describeSchemaViolation(Batch, ''), /did not match the schema/)

// 11. Prose leaked past the format (the narration failure: `Unexpected token
//     'T', "The demand"...`). The opening text is the actionable detail.
const prose = describeSchemaViolation(Batch, 'The demand was simple, and he refused it.')
assert.match(prose, /not valid JSON/)
assert.match(prose, /The demand/, 'must quote the start so the cause is visible in the log')

// 12. Valid JSON, wrong shape — here the per-field zod issues are what the
//     model needs, so the paths must survive into the message.
const wrongShape = describeSchemaViolation(Batch, '{"panels":[{"scene":"a door opens"}]}')
assert.match(wrongShape, /did not match the schema/)
assert.match(wrongShape, /panel_id/, 'the offending field path must be named')

// 13. Anything extractJson would have salvaged must NOT be reported as a
//     violation — otherwise the caller pays for a repair it did not need.
assert.match(describeSchemaViolation(Batch, '```json\n' + valid + '\n```'), /matched the schema/)

// 14. A long issue list is capped, so a 61-panel batch cannot flood the repair
//     prompt with more tokens than the call it is repairing.
const manyBad = JSON.stringify({ panels: Array.from({ length: 40 }, () => ({ scene: 'x' })) })
const capped = describeSchemaViolation(Batch, manyBad)
assert.ok(capped.split('\n').length <= 12, 'issue list must stay bounded')
assert.match(capped, /and \d+ more/, 'and must say how many were omitted')

console.log('jsonExtract.check.ts: all assertions passed')
