/**
 * Self-check for the Riot (comedy) narrator mode wiring.
 *
 * Run (from the repo root — same invocation as warmth.check.ts):
 *
 *   npx tsc main/features/narration/riot.check.ts --outDir node_modules/.cache/riot-check \
 *     --module commonjs --target es2022 --moduleResolution node \
 *     --esModuleInterop --skipLibCheck && node node_modules/.cache/riot-check/riot.check.js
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

console.log('riot.check.ts: all assertions passed')
