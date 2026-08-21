/**
 * Self-check for the `warmth` emotion path and the two mood/genre lookup fixes.
 *
 * Run (from the repo root — the outDir has to sit inside the repo so the
 * compiled output still resolves `zod` out of node_modules):
 *
 *   npx tsc main/features/narration/warmth.check.ts --outDir node_modules/.cache/warmth-check \
 *     --module commonjs --target es2022 --moduleResolution node \
 *     --esModuleInterop --skipLibCheck && node node_modules/.cache/warmth-check/warmth.check.js
 *
 * No test runner is configured in this repo, so this is a plain assert script
 * over the pure functions only — nothing here touches electron, the db, or a
 * model. It exists because all four fixes are silent-failure shaped: the old
 * bugs didn't throw, they just quietly routed romantic beats into `tension`
 * and dropped the genre hint, which only showed up in a rendered video.
 */
import assert from 'node:assert/strict'
import { nameAppearsInSource, normalizeEmotion, normalizeIntensity } from './narrationGuard'
import { applyChunkPacing } from './pacing'
import { buildGenreHint } from '../vision/panelVision'
import { buildToneBrief } from './prompts/narration'

// 1. warmth survives normalization, and the synonyms the model actually emits
//    land on it instead of falling through to neutral.
assert.equal(normalizeEmotion('warmth'), 'warmth')
for (const syn of ['romantic', 'intimate', 'tender', 'flustered', 'affection']) {
  assert.equal(normalizeEmotion(syn), 'warmth', `${syn} should normalize to warmth`)
}
// Regression guard: warmth must not have swallowed the existing mappings.
assert.equal(normalizeEmotion('fear'), 'tension')
assert.equal(normalizeEmotion('joy'), 'hype')
assert.equal(normalizeEmotion('nonsense-value'), 'neutral')

// 2. The blush beat: warmth at the intensity vision actually returned for it
//    (0.5) must come out slower than neutral AND get a real pause. Under the
//    old code this panel was `tension` 0.5 -> no pause at all.
const blush = applyChunkPacing('warmth', 0.5, 'She tries to shake off the memory of how close he was.')
const asTension = applyChunkPacing('tension', 0.5, 'She tries to shake off the memory of how close he was.')
assert.ok(blush.voicePause > 0, 'warmth at 0.5 must get a pause')
assert.equal(asTension.voicePause, 0, 'tension at 0.5 gets none — this is the bug being fixed')
assert.ok(blush.voiceSpeed < asTension.voiceSpeed, 'warmth must read slower than tension')
assert.ok(blush.voiceTension < asTension.voiceTension, 'warmth must soften the voice, not tighten it')

// 3. Multi-genre series get their focus lines. "romance, drama, action" matched
//    no GENRE_FOCUS key before, so the romance hint was silently never sent.
const hint = buildGenreHint({ genre: 'romance, drama, action', defaultTone: '' })
assert.ok(hint.includes('proximity'), 'romance focus must be injected for a multi-genre series')
assert.ok(hint.includes('power dynamics'), 'drama focus too')
assert.ok(hint.includes('escalation'), 'action focus too')
// Single genre still works, and an unknown one degrades to just the label.
assert.ok(buildGenreHint({ genre: 'romance' }).includes('proximity'))
assert.equal(buildGenreHint({ genre: 'cooking' }).trim(), 'Genre: cooking')

// 4. Tone brief: vision writes "Intimate, warm, and tense" for charged romantic
//    beats. First-match-wins used to hand that to `tense`.
const brief = buildToneBrief([
  { panelId: 1, environment: 'Intimate, warm, and tense.', isMeaningful: true },
  { panelId: 2, environment: 'Dark, intimate, and protective.', isMeaningful: true },
])
assert.ok(brief.includes('Chapter tone: romantic'), `expected romantic tone, got:\n${brief}`)
// A genuinely tense panel is still tense.
const tenseBrief = buildToneBrief([
  { panelId: 1, environment: 'Dread-filled and confrontational, rising tension.', isMeaningful: true },
])
assert.ok(tenseBrief.includes('Chapter tone: tense'), `expected tense tone, got:\n${tenseBrief}`)

// 5. Intensity unit mismatch (observed live: 113/119 panels came back 1.0-9.0
//    on a 0.0-1.0 field). Rescale, don't clamp — clamping pinned every one of
//    them to max intensity and flattened the whole chapter's pacing.
assert.equal(normalizeIntensity(0.4), 0.4, 'in-range values pass through untouched')
assert.equal(normalizeIntensity(1), 1)
assert.equal(normalizeIntensity(6), 0.6, 'a 1-10 answer must rescale, not clamp to 1')
assert.equal(normalizeIntensity(9), 0.9)
assert.equal(normalizeIntensity(0), 0)
assert.equal(normalizeIntensity(-3), 0)
assert.equal(normalizeIntensity(Number.NaN), 0)
assert.equal(normalizeIntensity(50), 1, 'anything past 10 is nonsense; cap it')
// The bug this guards: clamped, a 6 and a 9 were indistinguishable at 1.0.
// (non-empty narration required: an empty string takes applyChunkPacing's
// skip branch, which always returns a hold regardless of intensity.)
const line = 'He holds the bead over the edge once more.'
assert.equal(applyChunkPacing('tension', normalizeIntensity(3), line).voicePause, 0)
assert.ok(applyChunkPacing('tension', normalizeIntensity(9), line).voicePause > 0)
// Clamping instead of rescaling made these two identical — that was the bug.
assert.notEqual(
  applyChunkPacing('tension', normalizeIntensity(3), line).voiceTension,
  applyChunkPacing('tension', normalizeIntensity(9), line).voiceTension,
)

// 6. Cast names are validated against the chapter's own text, not against any
//    word list. Strings below are verbatim from return-of-the-mad-demon ch.1's
//    OCR; "White-haired elder" is the descriptor that was wrongly registered.
const source = `THE CLIFFS OF MANJANGAE. MAD DEMON. STOP WITH THE NONSENSE, AND HAND OVER
THE JADE OF HEAVEN YOU STOLE FROM US. DU DUN OFFICER OF SHINING LIGHT DEMONIC CULT
THIS IS THE INN I LIVED AT WHEN I WAS YOUNGER. JAHA LEE`
for (const real of ['Mad Demon', 'Officer of Shining Light', 'Jaha Lee', 'Du Dun'])
  assert.equal(nameAppearsInSource(real, source), true, `${real} is said out loud, must be accepted`)
for (const invented of ['White-haired elder', 'the old man', 'Character in red robe'])
  assert.equal(nameAppearsInSource(invented, source), false, `${invented} is never said, must be rejected`)
// Case and punctuation/spacing noise from OCR must not cause a miss.
assert.equal(nameAppearsInSource('mad  demon', source), true)
assert.equal(nameAppearsInSource('Mad-Demon', source), true)
assert.equal(nameAppearsInSource('', source), false)
assert.equal(nameAppearsInSource('Mad Demon', ''), false)

console.log('warmth.check.ts: all assertions passed')
