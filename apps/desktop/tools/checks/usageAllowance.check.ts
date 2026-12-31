import assert from 'assert'
import { reportedCost } from '../../main/shared/llm/reportedCost'
import { parseOpenCodeAllowance } from '../../main/features/usage/allowanceParse'

// OpenRouter still reads its billed top-level cost.
assert.equal(reportedCost('openrouter', { cost: 0.0042 }), 0.0042)
assert.equal(reportedCost('openrouter', {}), undefined)
assert.equal(reportedCost('gemini', { cost: 'nope' }), undefined)

// OpenCode Go: top-level cost is 0 inside the plan; allowance is the real plan spend.
assert.equal(reportedCost('opencode', { cost: 0, opencode: { allowance: 0.0123 } }), 0.0123)
// Over-limit / pay-as-you-go balance charge adds to it.
assert.equal(reportedCost('opencode', { cost: 0.01, opencode: { allowance: 0.0123 } }), 0.0223)
// Balance-only response (no allowance block) still records the charged dollars.
assert.equal(reportedCost('opencode', { cost: 0.005 }), 0.005)
assert.equal(reportedCost('opencode', { cost: 0, opencode: {} }), 0)
assert.equal(reportedCost('opencode', null), undefined)

const body = {
  usage: {
    rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
    weekly: { status: 'rate-limited', percent: 100, resetsAt: '2026-11-23T00:00:00.000Z' },
    monthly: { status: 'ok', percent: 50, resetsAt: '2026-12-01T00:00:00.000Z' },
  },
}
assert.deepEqual(parseOpenCodeAllowance(body)?.rolling, body.usage.rolling)
assert.equal(parseOpenCodeAllowance(body)?.weekly.status, 'rate-limited')
assert.equal(parseOpenCodeAllowance({ usage: { rolling: body.usage.rolling } }), null, 'all three meters required')
assert.equal(parseOpenCodeAllowance({ error: 'nope' }), null)

console.log('usageAllowance.check.ts: all assertions passed')
