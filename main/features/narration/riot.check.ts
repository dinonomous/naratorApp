/**
 * Self-check for the Riot (comedy) narrator mode wiring.
 *
 * Run (from the repo root — same invocation as warmth.check.ts):
 *
 *   npx tsc main/features/narration/riot.check.ts --outDir node_modules/.cache/riot-check \
 *     --module commonjs --target es2022 --moduleResolution node \
 *     --esModuleInterop --skipLibCheck && node node_modules/.cache/riot-check/narration/riot.check.js
 *
 * (the `narration/` segment is tsc's inferred rootDir — this file imports across
 * feature folders, so the common root is `main/features`, not this directory.)
 *
 * Every failure mode here is silent: an unregistered mode falls back to `ghost`
 * without throwing, so a series set to Riot would just quietly narrate like the
 * cold action narrator and nobody would know until they watched the video.
 */
import assert from 'node:assert/strict'
import {
  getNarrationSampling,
  getNarrationSystem,
  validateMode,
  validateNarrationPerson,
} from './prompts/personality'
import { buildBatchPacingBrief } from './prompts/continuity'
import { buildNarrationPrompt } from './prompts/narration'
import { FINAL_CHECK } from './prompts/common'
import { applyChunkPacing } from './pacing'
import { buildGenreHint } from '../vision/panelVision'

// 1. The mode is registered — an unknown mode silently becomes `ghost`.
assert.equal(validateMode('riot'), 'riot')
assert.equal(validateMode('RIOT '), 'riot')
assert.equal(validateNarrationPerson(null, 'riot'), 'third')
assert.equal(validateMode('slapstick'), 'ghost', 'unknown modes must still fall back')

// 2. The assembled system prompt is Riot's, not a fallback, and carries both
//    the voice prompt and the Riot DNA (the two are concatenated in index.ts).
const system = getNarrationSystem('riot', 'third')
assert.ok(system.includes('THE RIOT'), 'riot voice prompt must be in the system block')
assert.ok(system.includes('MODE DNA (Riot)'), 'riot DNA must be in the system block')
assert.ok(!system.includes('MODE DNA (causal recap)'), 'riot must not inherit ACTION_DNA')
// The skip rule inversion is the one that costs a punchline if it regresses.
assert.ok(system.includes('reaction-face panel'), 'riot must keep the do-not-skip payoff rule')
// The two rules that stop the mode degenerating into a joke on every panel: the
// gate (what licenses a swing) and the budget (how often). Without them the mode
// reads as rambling commentary with the plot lost between attempts.
assert.ok(system.includes('WHERE A JOKE IS ALLOWED'), 'riot must keep the joke-trigger gate')
assert.ok(/BUDGET:/.test(system), 'riot must keep the swing budget')
assert.ok(system.includes('THE TEST:'), 'riot must keep the jokes-deleted recap test')

// 3. Sampling exists for the mode (a missing entry would spread `undefined`
//    into the request body) and is looser than the next-loosest mode.
const riot = getNarrationSampling('riot')
assert.ok(riot.temperature > getNarrationSampling('witness').temperature)
assert.ok(riot.topK > 0 && riot.topP > 0 && riot.topP <= 1)

// 4. The pacing brief branches to riot instead of the generic causal-flow text.
const brief = buildBatchPacingBrief(
  [
    { panelId: 1, scene: 'He picks up the wrong bottle.', environment: 'comedy setup' },
    { panelId: 2, scene: 'His face collapses into a chibi scream.', environment: 'comedy payoff' },
  ],
  'riot',
)
assert.ok(brief.includes('punchline'), `riot pacing branch missing:\n${brief}`)
assert.ok(!brief.includes('Write causal story flow'), 'riot must not get the default branch')
// Regression guard: the other modes keep their own branches.
assert.ok(buildBatchPacingBrief([{ panelId: 1, scene: 'x' }], 'witness').includes('one flowing story'))
assert.ok(buildBatchPacingBrief([{ panelId: 1, scene: 'x' }], 'ghost').includes('Write causal story flow'))

// 5. Vision gets the comedy signal from the MODE even when genre is blank or
//    lists nothing comedic — that's the whole point of threading it through.
const hint = buildGenreHint({ genre: 'action, fantasy', defaultTone: '', narratorMode: 'riot' })
assert.ok(hint.includes('Riot'), `riot vision hint missing:\n${hint}`)
assert.ok(hint.includes('escalation'), 'action genre focus must still be injected alongside it')
assert.equal(
  buildGenreHint({ genre: 'action', narratorMode: 'ghost' }).includes('Riot'),
  false,
  'non-riot modes must not get the comedy hint',
)
// Existing callers pass no narratorMode at all — that must stay valid.
assert.equal(buildGenreHint({ genre: 'cooking' }).trim(), 'Genre: cooking')

// 6. Comic timing: a short high-intensity humor line gets a pre-roll pause (the
//    beat before the punch). Without it the punchline runs out of the setup's
//    tail. The setup itself — a longer neutral line — must NOT get that pause.
const punch = applyChunkPacing('humor', 0.8, 'Wrong.')
assert.ok(punch.voicePause > 0, `riot punchline must get a pre-roll pause: ${punch.voicePause}`)
const setup = applyChunkPacing(
  'neutral',
  0.4,
  'Nothing could possibly go wrong with a job as simple as this one.',
)
assert.equal(setup.voicePause, 0, 'a long low-intensity setup line must stay pauseless')

// 6. The final-check tail must be the LAST thing in the prompt. Its entire
//    value is position: the same rules stated only in the system block, 20k
//    characters earlier, were measurably ignored.
const built = buildNarrationPrompt('mem', 'chars', [{ panelId: 1, scene: 'he trips' }], {
  personalityMode: 'riot',
})
// Assert POSITION, not wording — the wording is meant to be edited, the
// position is the whole mechanism.
assert.ok(built.includes(FINAL_CHECK), 'final check must be present in the prompt')
assert.ok(
  built.trimEnd().endsWith(FINAL_CHECK.trimEnd()),
  'final check must be LAST — anything appended after it defeats the point',
)
assert.ok(built.indexOf(FINAL_CHECK) > built.indexOf('Panel facts'), 'must come after the facts')

console.log('riot.check.ts: all assertions passed')
