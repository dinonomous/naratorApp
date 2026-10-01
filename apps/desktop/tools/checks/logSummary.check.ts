// A log file leaves the machine in a bug report: secrets must never reach it, and one call must stay one line.
import assert from 'node:assert/strict'
import { summarizeInput } from '../../main/core/logSummary'

assert.equal(summarizeInput(undefined), '')
assert.equal(summarizeInput(42), '42')
assert.equal(summarizeInput({ chapterId: 7 }), '{"chapterId":7}')

const keyed = summarizeInput({ provider: 'openrouter', key: 'sk-or-SECRET', nested: { apiToken: 'abc', refreshToken: 'def' } })
assert.ok(!/SECRET|abc|def/.test(keyed), keyed)
assert.ok(keyed.includes('"provider":"openrouter"'))

const long = summarizeInput({ text: 'x'.repeat(5000) })
assert.ok(long.length < 120 && long.includes('5000 chars'), long)

assert.ok(summarizeInput({ ids: Array.from({ length: 100 }, (_, i) => i) }).includes('+92'))
assert.ok(summarizeInput({ a: { b: { c: { d: 1 } } } }).includes('{…}'))
assert.ok(summarizeInput(Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, 'v'.repeat(30)]))).length <= 401)

const cyc: Record<string, unknown> = {}
cyc.self = cyc
assert.equal(typeof summarizeInput(cyc), 'string')
console.log('logSummary.check.ts: all assertions passed')
