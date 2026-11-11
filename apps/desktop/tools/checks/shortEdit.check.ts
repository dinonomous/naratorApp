/**
 * Shorts editor inputs (plan 32 S8): knob bounds, the script shape, the refusal message a harness reads, and that the
 * rules text a writer is handed carries every rule the validator enforces. Plain node.
 */
import assert from 'node:assert/strict'
import { knobs, refusal, ShortScriptSchema, SHORT_RULES } from '../../main/features/shorts/edit'
import { SHORTS } from '../../main/features/shorts/shorts.config'

// knobs: inclusive bounds
for (const ok of [-12, 0, 12]) assert.ok(knobs.musicLevelDb.safeParse(ok).success)
for (const bad of [-12.1, 12.1]) assert.ok(!knobs.musicLevelDb.safeParse(bad).success)
for (const ok of [0.7, 1, 1.5]) assert.ok(knobs.voiceSpeed.safeParse(ok).success)
for (const bad of [0.69, 1.51, 0]) assert.ok(!knobs.voiceSpeed.safeParse(bad).success)

// script shape
const shot = { panelId: 1, atWord: 0 }
const script = { chapters: [1], sentences: [{ text: 'a b c', shots: [shot] }] }
const parsed = ShortScriptSchema.parse(script)
assert.equal(parsed.sentences[0].shots[0].effect, 'push-in', 'effect defaults to push-in')
assert.ok(!ShortScriptSchema.safeParse({ ...script, chapters: [] }).success, 'needs a chapter')
assert.ok(!ShortScriptSchema.safeParse({ ...script, sentences: [{ text: 'x', shots: [] }] }).success, 'needs a shot')
assert.ok(
  !ShortScriptSchema.safeParse({ ...script, sentences: [{ text: 'x', shots: [{ ...shot, effect: 'sweep' }] }] }).success,
  'long-video effects are not shorts effects',
)
assert.ok(
  !ShortScriptSchema.safeParse({ ...script, sentences: [{ text: 'x', pauseBefore: 1.6, shots: [shot] }] }).success,
  'pauseBefore over the max',
)
assert.ok(
  !ShortScriptSchema.safeParse({ ...script, chapters: Array.from({ length: 9 }, (_, i) => i) }).success,
  'more than the writer cap of chapters',
)

// refusal: every problem, and the instruction to resend; update_short keys on this prefix
const message = refusal(['needs one sentence marked as the drop', '90 words; a short runs 125-155'])
assert.ok(message.startsWith('The script was not saved'))
assert.ok(message.includes('needs one sentence marked as the drop') && message.includes('90 words'))
assert.ok(message.includes('send the whole script again'))

// the rules carry the numbers the validator enforces (a changed knob changes the text)
assert.ok(SHORT_RULES.includes(`about ${SHORTS.wordsPerSecond} words a second`), 'rate comes from config')
assert.ok(!SHORT_RULES.includes('3.5'))
for (const must of [
  `${SHORTS.words.min}-${SHORTS.words.max}`,
  String(SHORTS.pauseMaxSeconds),
  'split(/\\s+/)',
  '"drop": true',
  'NEVER the series title',
  'push-in',
]) {
  assert.ok(SHORT_RULES.includes(must), `rules mention ${must}`)
}
console.log('shortEdit.check: ok')
