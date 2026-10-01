/**
 * "Thinking: off" on OpenRouter. Sending nothing is the default thinking level
 * (Gemini 3.8: 1,542 of 2,562 output tokens on one vision batch), so off asks for
 * `none` and steps down for models that refuse. Each error string below is what
 * OpenRouter actually returned in a live probe.
 */
import assert from 'node:assert/strict'
import {
  learnOffStep,
  nextOffStep,
  offStepFor,
  reasoningForStep,
  setReasoning,
} from '../../main/shared/llm/reasoning'

const mandatory = new Error('400 Reasoning is mandatory for this endpoint and cannot be disabled.')
const noEndpoints = new Error(
  '404 No endpoints found that can handle the requested parameters. To learn more about provider routing, visit: https://openrouter.ai/docs',
)

// What each rung sends.
assert.deepEqual(reasoningForStep('none'), { effort: 'none' })
assert.deepEqual(reasoningForStep('minimal'), { effort: 'minimal' })
assert.equal(reasoningForStep('omitted'), undefined, 'the last rung sends no reasoning parameter at all')

// The ladder: none -> minimal (mandatory) -> omitted (no host takes the parameter), and never loops.
assert.equal(nextOffStep('none', mandatory), 'minimal')
assert.equal(nextOffStep('minimal', noEndpoints), 'omitted')
assert.equal(nextOffStep('none', noEndpoints), 'omitted', 'a model with no reasoning parameter skips straight to omitted')
assert.equal(nextOffStep('minimal', mandatory), null, 'minimal is the floor: a repeat refusal is a real failure')
assert.equal(nextOffStep('omitted', noEndpoints), null, 'nothing left to remove')
for (const step of ['none', 'minimal'] as const) {
  assert.equal(nextOffStep(step, new Error('429 rate limited')), null, 'a rate limit is not a reasoning problem')
  assert.equal(nextOffStep(step, new Error('zod validation error: bad shape')), null)
  assert.equal(nextOffStep(step, 'socket hang up'), null, 'non-Error throwables are handled')
}

// A refusal is remembered per model, so the next instance skips the doomed first request.
assert.equal(offStepFor('google/gemini-3.8-flash'), 'none')
learnOffStep('google/gemini-3.8-flash', 'minimal')
assert.equal(offStepFor('google/gemini-3.8-flash'), 'minimal')
assert.equal(offStepFor('moonshotai/kimi-k2.5'), 'none', 'and only for that model')

// The rewrite is IN PLACE on both copies. ChatOpenAI builds a second `completions` model that shares the
// modelKwargs object by reference and is what the request body is read from; rebinding either would
// silently keep sending the old value.
const shared = { provider: { require_parameters: true }, reasoning: { effort: 'none' } }
const llm = { modelKwargs: shared, completions: { modelKwargs: shared } }
setReasoning(llm, { effort: 'minimal' })
assert.equal(llm.modelKwargs, shared, 'outer object identity kept')
assert.equal(llm.completions.modelKwargs, shared, 'completions object identity kept')
assert.deepEqual(shared.reasoning, { effort: 'minimal' })
assert.deepEqual(shared.provider, { require_parameters: true }, 'other kwargs untouched')

setReasoning(llm, undefined)
assert.ok(!('reasoning' in shared), 'omitted removes the key rather than sending undefined')

// Copies that do NOT share the object are both written.
const apart = { modelKwargs: {} as Record<string, unknown>, completions: { modelKwargs: {} as Record<string, unknown> } }
setReasoning(apart, { effort: 'none' })
assert.deepEqual(apart.modelKwargs.reasoning, { effort: 'none' })
assert.deepEqual(apart.completions.modelKwargs.reasoning, { effort: 'none' })

console.log('reasoning.check.ts: all assertions passed')
