/**
 * Model-call traces (main/shared/llm/callTrace.ts, NARATOR_TRACE_LLM). A trace is only useful if it is readable:
 * a vision batch's images must shrink to a size, and a line must land in its chapter's file.
 */
import assert from 'node:assert/strict'
import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { contentText, traceFile, traceLine, traceMessages } from '../../main/shared/llm/callTrace'

assert.equal(traceFile({ seriesSlug: 'true-beauty', chapterNumber: 7 }), 'true-beauty/ch007.jsonl')
assert.equal(traceFile({ seriesSlug: 'true-beauty' }), 'true-beauty/series.jsonl', 'a range or cover call is booked to the series')
assert.equal(traceFile({}), '_unscoped/series.jsonl')
assert.equal(traceFile({ seriesSlug: '../evil', chapterNumber: 1 }), '_evil/ch001.jsonl', 'a slug never escapes the traces folder')

const png = `data:image/png;base64,${'A'.repeat(4096)}`
assert.equal(
  contentText([
    { type: 'text', text: 'Panel 3' },
    { type: 'image_url', image_url: { url: png } },
    { type: 'thinking', thinking: 'hmm' },
  ]),
  'Panel 3\n[image image/png ~3kB]\n[thinking] hmm',
)
assert.equal(contentText('plain'), 'plain')

// LangChain hands chat callbacks BaseMessage[][]; roles come from _getType().
const msg = { _getType: () => 'human', content: [{ type: 'text', text: 'hi' }] }
assert.deepEqual(traceMessages([[msg]]), [{ role: 'human', content: 'hi' }])
// A system message (plan 33 P2) is traced like any other, ahead of the prompt.
assert.deepEqual(traceMessages([[new SystemMessage('rules'), new HumanMessage('prompt')]]), [
  { role: 'system', content: 'rules' },
  { role: 'human', content: 'prompt' },
])

const line = traceLine({
  llmCallId: 42,
  at: 't',
  stage: 'vision',
  label: 'vision',
  model: 'm',
  servedBy: null,
  ok: true,
  error: null,
  prompt: [{ role: 'human', content: 'a\nb' }],
  response: 'ok',
})
assert.ok(line.endsWith('\n') && !line.slice(0, -1).includes('\n'), 'one call = one line, newlines escaped')
assert.equal(JSON.parse(line).llmCallId, 42)

console.log('callTrace.check.ts OK')
