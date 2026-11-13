/**
 * Narration behavior checks — merged from the old warmth.check.ts and
 * riot.check.ts, which between them held ~85 assertions, ~55 of which only
 * asserted that a given sentence still existed somewhere in a prompt string.
 * Those were tripwires on text a human edits deliberately: they never caught a
 * bug, they just made editing a prompt break the "tests".
 *
 * What survives is the part that tests LOGIC — the pure functions where a
 * mistake is silent and only shows up in a rendered video:
 *   - pacing math (emotion + intensity -> speed/tension/pause)
 *   - emotion validation via the tag schema
 *   - mode/person validation and sampling
 *   - CONTRACT_TAIL's POSITION in the assembled prompt (structural, not textual —
 *     its whole value is being last, and that is code, not wording), and the
 *     system message being identical for every mode and series (so it caches)
 */
import assert from 'node:assert/strict'
import { rescaleIntensity } from '../../main/features/narration/graph'
import { cleanNarrationText, TAG_OUTPUT } from '../../main/features/narration/prompts/common'
import { CONTRACT_TAIL, NARRATION_CONTRACT } from '../../main/features/narration/prompts/contract'
import { HOUSE_STYLE, HOUSE_STYLE_CHECK } from '../../main/features/narration/prompts/houseStyle'
import {
  getNarrationSampling,
  getNarrationStyle,
  builtinVoice,
  CUSTOM_STYLE_MAX,
  getNarrationStyleCheck,
  seriesNarrator,
  validateMode,
  validateNarrationPerson,
} from '../../main/features/narration/prompts/personality'
import { applyChunkPacing } from '../../main/features/narration/pacing'
import { buildNarrationPrompt, buildTagPrompt, EMOTIONS, TagChunkOutSchema } from '../../main/features/narration/prompts/narration'

// ── emotion is pinned by the schema, not by a synonym table ────────────────
// `warmth` is the one value the original port lacked. Without it the model had
// nowhere to put affection/fluster/intimacy and forced them into `tension`,
// which reads as dread through pacing and the Ken Burns table — measured on
// the-mafia-nanny-legacy ch.9: 28 of 62 panels came back `tension`, including
// every romantic beat in the chapter.
assert.ok(EMOTIONS.includes('warmth'), 'warmth must stay in the canonical set')

const parseEmotion = (emotion: unknown): string => TagChunkOutSchema.parse({ panel_id: 1, emotion }).emotion
assert.equal(parseEmotion('warmth'), 'warmth')
assert.equal(parseEmotion('tension'), 'tension')
// Degrade, never throw: one bad enum must not cost a whole batch of narration.
assert.equal(parseEmotion('romantic'), 'neutral')
assert.equal(parseEmotion(undefined), 'neutral')
assert.equal(parseEmotion(42), 'neutral')

// ── warmth pacing: slower and SOFTER than tension, and it gets a pause ─────
// The blush beat at the intensity vision actually returned for it (0.5). Under
// the old code this panel was `tension` 0.5 and got no pause at all.
const blushLine = 'She tries to shake off the memory of how close he was.'
const blush = applyChunkPacing('warmth', 0.5, blushLine)
const asTension = applyChunkPacing('tension', 0.5, blushLine)
assert.ok(blush.voicePause > 0, 'warmth at 0.5 must get a pause')
assert.equal(asTension.voicePause, 0, 'tension at 0.5 gets none — this is the bug being fixed')
assert.ok(blush.voiceSpeed < asTension.voiceSpeed, 'warmth must read slower than tension')
assert.ok(blush.voiceTension < asTension.voiceTension, 'warmth must soften the voice, not tighten it')

// An unknown emotion must fall back to neutral, not crash or produce NaN.
const unknown = applyChunkPacing('nonsense-value', 0.5, blushLine)
assert.deepEqual(unknown, applyChunkPacing('neutral', 0.5, blushLine))

// Comic timing: a short high-intensity humor line gets the pre-roll beat before
// the punch. A long low-intensity setup line must NOT.
assert.ok(applyChunkPacing('humor', 0.8, 'Wrong.').voicePause > 0, 'punchline needs a pre-roll')
assert.equal(
  applyChunkPacing('neutral', 0.4, 'Nothing could possibly go wrong with a job as simple as this one.').voicePause,
  0,
  'a long low-intensity setup line must stay pauseless',
)

// ── intensity unit mismatch ────────────────────────────────────────────────
// Observed live: 113 of 119 panels answered 1.0-9.0 on a 0.0-1.0 field.
// Rescale, don't clamp — clamping pinned every one to max and flattened the
// chapter. The schema can't do this (it cannot tell a 6 from a 0.6).
assert.equal(rescaleIntensity(0.4), 0.4, 'in-range values pass through untouched')
assert.equal(rescaleIntensity(1), 1)
assert.equal(rescaleIntensity(6), 0.6, 'a 1-10 answer must rescale, not clamp to 1')
assert.equal(rescaleIntensity(9), 0.9)
assert.equal(rescaleIntensity(0), 0)
assert.equal(rescaleIntensity(-3), 0)
assert.equal(rescaleIntensity(Number.NaN), 0)
assert.equal(rescaleIntensity(50), 1, 'anything past 10 is nonsense; cap it')
assert.equal(TagChunkOutSchema.parse({ panel_id: 1, intensity: 6 }).intensity, 6, 'schema must not rescale')
assert.equal(TagChunkOutSchema.parse({ panel_id: 1, intensity: 'x' }).intensity, 0)

// Clamped instead of rescaled, a 6 and a 9 were indistinguishable — the bug.
const line = 'He holds the bead over the edge once more.'
assert.equal(applyChunkPacing('tension', rescaleIntensity(3), line).voicePause, 0)
assert.ok(applyChunkPacing('tension', rescaleIntensity(9), line).voicePause > 0)
assert.notEqual(
  applyChunkPacing('tension', rescaleIntensity(3), line).voiceTension,
  applyChunkPacing('tension', rescaleIntensity(9), line).voiceTension,
)

// ── the vision contract ────────────────────────────────────────────────────
// vision v2 emits speaker-classified dialogue. Each label below is a distinct
// instruction for the narrator, and each was absent from the prompt before:
// a caption box is narration the page already did (re-reading it double-narrates),
// (thinking) is interior, Off-panel has no visible source, System is a status window.
// Labels are matched WITHOUT their colon on purpose: rendering one as
// `Narrator: "..."` is what taught the model to emit screenplay (see the
// labelDemo pin below). The narrator must still be told what each label means.
for (const label of ['(thinking)', 'Narrator', 'System', 'Off-panel']) {
  assert.ok(NARRATION_CONTRACT.includes(label), `narration must be told what vision's "${label}" label means`)
}
// Vision states uncertainty explicitly now; the narrator must not resolve it either.
assert.ok(NARRATION_CONTRACT.includes('unresolved for you too'), 'stated-unresolved must stay unresolved')
// Rules vision v2 now enforces at source must NOT be re-litigated here — that
// duplication is what pushed this prompt to 84 simultaneous instructions.
for (const dead of ['Panel facts will not be consistent', 'a sound effect in panel facts']) {
  assert.ok(!NARRATION_CONTRACT.includes(dead), `vision already handles this: "${dead}"`)
}

// ── mode / person resolution ───────────────────────────────────────────────
// An unregistered mode silently falls back to the default (witness), so a series set to Riot
// would just narrate like the plain storyteller with nothing thrown.
assert.equal(validateMode('riot'), 'riot')
assert.equal(validateMode('RIOT '), 'riot')
assert.equal(validateMode('slapstick'), 'witness', 'unknown modes must fall back')
assert.equal(validateMode(''), 'witness', 'an unconfigured series gets the storyteller, not the cold action voice')
assert.equal(validateNarrationPerson(null, ''), 'interior_peaks', "the default mode's own person")
assert.equal(validateNarrationPerson(null, 'riot'), 'third')
assert.equal(validateNarrationPerson('interior_peaks', 'ghost'), 'interior_peaks')

// Each mode assembles a distinct style (a missing STYLES entry would silently yield `undefined` in
// the middle of the prompt), and every one starts from the house style.
const systems = new Map(['ghost', 'herald', 'witness', 'descent', 'riot'].map((m) => [m, getNarrationStyle(m)]))
for (const [mode, sys] of systems) {
  assert.ok(sys.length > 1000, `${mode} must assemble a real style`)
  assert.ok(sys.startsWith(HOUSE_STYLE), `${mode} must start with the house style`)
  assert.ok(!sys.includes('undefined'), `${mode} has a missing prompt or DNA entry`)
}
assert.equal(new Set(systems.values()).size, systems.size, 'every mode must be distinct')
// Every mode has its own read-back, and it lands after the facts with the other checks.
for (const mode of systems.keys()) {
  const check = getNarrationStyleCheck(mode)
  const user = buildNarrationPrompt('m', 'c', [{ panelId: 1, scene: 'x' }], { personalityMode: mode }).user
  assert.ok(check.length > 0 && user.indexOf(check) > user.indexOf('<panel_facts>'), `${mode} must carry its check after the facts`)
}

// Sampling must exist per mode — a missing entry spreads `undefined` into the
// request body — and riot stays the loosest, because a timid sample reads as a
// flat retelling with no punchline.
for (const mode of systems.keys()) {
  const s = getNarrationSampling(mode)
  assert.ok(s.temperature > 0 && s.topK > 0 && s.topP > 0 && s.topP <= 1, `${mode} sampling must be real`)
}
assert.ok(getNarrationSampling('riot').temperature > getNarrationSampling('witness').temperature)

// ── mode guidance lives in the personality prompt, nowhere else ────────────
// It used to be restated per batch by buildBatchPacingBrief, which also re-sent
// the panel facts verbatim. Deleted; these pins keep the one real copy honest.
assert.ok(systems.get('riot')!.includes('swing'), 'riot must carry its own swing budget')
assert.ok(!systems.get('ghost')!.includes('swing'), 'the swing budget is riot-only')
assert.ok(systems.get('descent')!.includes('wrong final word'), 'descent must carry its own structure rule')

// ── CONTRACT_TAIL position, and a system message that never varies ─────────
// Position is the entire mechanism: the same rules stated only in the system
// message, 20k characters earlier, were measurably ignored. Asserted structurally
// so the wording stays free to change.
const built = buildNarrationPrompt('mem', 'chars', [{ panelId: 1, scene: 'he trips' }], {
  personalityMode: 'riot',
})
assert.ok(built.user.includes(CONTRACT_TAIL), 'the contract tail must be present in the user message')
assert.ok(
  built.user.trimEnd().endsWith(CONTRACT_TAIL.trimEnd()),
  'the contract tail must be LAST — anything appended after it defeats the point',
)
assert.ok(built.user.includes(HOUSE_STYLE_CHECK), 'the house style check must be present')
assert.ok(built.user.indexOf(HOUSE_STYLE_CHECK) < built.user.indexOf(CONTRACT_TAIL), 'the style check comes before the tail')
assert.ok(built.user.indexOf('<panel_facts>') < built.user.indexOf(HOUSE_STYLE_CHECK), 'both checks come after the facts')
assert.ok(!built.user.includes(NARRATION_CONTRACT), 'the contract is the system message, not repeated in the user message')

// The system message is the same bytes for every mode, person and series (no series data in it), so a
// provider can cache it; the data and the voice are in the user message.
{
  const systemsSeen = new Set<string>()
  for (const mode of systems.keys()) {
    for (const extra of [{ narrationPerson: 'first' }, { narrationPerson: 'third', seriesContext: 'Title: Zebra Crossing' }]) {
      const m = buildNarrationPrompt('mem', 'chars', [{ panelId: 1, scene: 'x' }], { personalityMode: mode, ...extra })
      systemsSeen.add(m.system)
      assert.ok(m.user.includes(`<style>\n${getNarrationStyle(mode)}\n</style>`), `${mode}: the style goes in the user message`)
    }
  }
  assert.equal(systemsSeen.size, 1, 'the system message must be identical across modes, persons and series')
  assert.equal([...systemsSeen][0], NARRATION_CONTRACT)
  assert.ok(!NARRATION_CONTRACT.includes('Zebra'))

  // Data order and tags: style, person, series, cast, story, characters, [prior panels], facts, length, task, checks.
  const tags = ['style', 'narration_person', 'series', 'cast', 'story_so_far', 'character_notes', 'panel_facts', 'length']
  const at = tags.map((t) => built.user.indexOf(`<${t}>`))
  assert.ok(at.every((i) => i >= 0) && at.every((i, k) => k === 0 || i > at[k - 1]), 'data tags must all be present, in order')
  assert.ok(!built.user.includes('<prior_panels>'), 'an empty prior-panels block is omitted, tag and all')
  const withPrior = buildNarrationPrompt('m', 'c', [{ panelId: 6, scene: 'x' }], { priorPanelsBlock: '## Prior panels\nPanel 5' })
  assert.ok(withPrior.user.includes('<prior_panels>\n## Prior panels\nPanel 5\n</prior_panels>'))
  assert.ok(withPrior.user.indexOf('<prior_panels>') < withPrior.user.indexOf('<panel_facts>'))
  assert.ok(buildNarrationPrompt('m', 'c', [{ panelId: 1, scene: 'x' }], { isChapterOpen: true }).user.includes('CHAPTER OPEN'))
  assert.ok(!built.user.includes('CHAPTER OPEN'), 'only a batch that holds panel 1 gets the chapter-open block')
}

// tag: its own system message (TAG_OUTPUT) and tagged data, so nothing of narrate's rules leaks in.
{
  const t = buildTagPrompt('He runs. She follows.', [{ panelId: 1, scene: 'chase' }], ['Who sent him?'])
  assert.equal(t.system, TAG_OUTPUT)
  for (const tag of ['open_threads', 'narration_segments', 'panels'])
    assert.ok(t.user.includes(`<${tag}>`) && t.user.includes(`</${tag}>`), tag)
  assert.ok(t.user.includes('1. He runs.') && t.user.includes('Who sent him?'))
  assert.ok(!t.user.includes(TAG_OUTPUT))
}

// A tag the model echoes from the prompt's XML-style blocks is stripped before TTS; a name tag never is.
assert.equal(cleanNarrationText('<style>He ran.</style> <panel_facts>She followed.'), 'He ran. She followed.')
const nameTags = '{#3|the scarred man} nods. {n1|the cloaked figure} waits, then {#3} leaves.'
assert.equal(cleanNarrationText(nameTags), nameTags)
assert.equal(cleanNarrationText('Two <b>men</b> at 5 < 6 and 7 > 3.'), 'Two men at 5 < 6 and 7 > 3.')
// Em dashes become a comma pause: the voice stumbles on them and every model still writes them.
assert.equal(cleanNarrationText('He waits — then runs.'), 'He waits, then runs.')
assert.equal(cleanNarrationText('It hit him—hard.'), 'It hit him, hard.')
assert.equal(cleanNarrationText('Chapters [ch3–9] stay en-dash safe.'), 'Chapters stay en-dash safe.')

// ── the shared rule that dialogue is REPORTED, never quoted ────────────────
// Not a wording tripwire: both halves below are mechanisms with a measured
// failure behind them.
//
// (1) A speaker-label table that DEMONSTRATES its labels with quoted strings
// ("Rhea: \"...\"") teaches the model an OUTPUT shape, not an input format.
// The Aug 28 run mirrored it back as screenplay — stage direction plus
// transcript, 39 quoted spans per 1k words against a reference band of 0-5 —
// and leaked the label itself into the prose ("The narrator answers for her:").
// Describe the labels; never render one followed by a quote.
const labelDemo = /^\s*\w[\w ()]*: *["\u201c]/m
assert.ok(
  !labelDemo.test(NARRATION_CONTRACT + HOUSE_STYLE),
  'shared rules must not demonstrate a speaker label followed by a quoted string',
)

// (2) The rule has to be SHARED (the house style). It used to live only in ghost and witness, so
// herald, descent and riot never received it at all.
for (const [mode, sys] of systems) {
  const heading = "\u2501\u2501 CARRY THE LINE, DON'T QUOTE IT \u2501\u2501"
  assert.ok(sys.includes(heading), `${mode} must inherit the reported-speech rule`)
  // The decorated heading, not the bare phrase: a mode CROSS-REFERENCING the
  // rule by name is fine and wanted; a second copy of the block is not.
  assert.equal(sys.split(heading).length - 1, 1, `${mode} must carry exactly one copy of the rule, not a mode-local duplicate`)
}

// ── riot's ban list tracks the reference channel it is modelled on ─────────
// Relaxed deliberately: the reference uses casual second person and reactor
// voice throughout. What stays banned is what STALLS (suspense bait) or
// unpacks the joke — neither appears in the reference.
const riot = systems.get('riot')!
for (const kept of ['the irony is not lost', 'absolute chaos', 'guess what happens next?']) {
  assert.ok(riot.includes(kept), `riot must still ban: ${kept}`)
}
for (const lifted of ['"bro"', '"unhinged"', '"our guy"']) {
  assert.ok(!riot.includes(lifted), `riot no longer bans ${lifted} — stale ban left behind`)
}

// ── length budget reaches the prompt and scales with the batch ─────────────
// The video holds each panel exactly as long as its line takes to speak, so
// this number IS the running time. A budget that silently failed to render
// would look identical in the logs and only show up as an 8-minute video.
{
  const facts = Array.from({ length: 10 }, (_, i) => ({ panelId: i + 1, scene: 'x' }))
  const withBudget = buildNarrationPrompt('m', 'c', facts, { wordsPerPanel: 13 }).user
  assert.ok(withBudget.includes('130 words'), '10 panels x 13 must state a 130-word budget')
  assert.ok(withBudget.includes('10 panels here'), 'the panel count must be stated alongside it')

  // It scales, rather than being a fixed string that happens to contain a number.
  assert.ok(buildNarrationPrompt('m', 'c', facts, { wordsPerPanel: 25 }).user.includes('250 words'))
  assert.ok(buildNarrationPrompt('m', 'c', facts.slice(0, 4), { wordsPerPanel: 13 }).user.includes('52 words'))

  // Budget sits AFTER the panel facts and before the checks — a length rule
  // stated up in the system block is the one instruction that reliably goes
  // missing, which is how the 8-minute chapter happened.
  assert.ok(withBudget.indexOf('<length>') > withBudget.indexOf('<panel_facts>'), 'the budget must come after the facts')
  assert.ok(withBudget.indexOf('<length>') < withBudget.indexOf(HOUSE_STYLE_CHECK), 'the checks come after the budget')
  assert.ok(withBudget.indexOf('<length>') < withBudget.indexOf(CONTRACT_TAIL), 'the contract tail stays last')
}

// ── every mode must forbid reusing this prompt's own example lines ─────────
// It lived only in riot. A witness-mode chapter came back with three lines
// lifted verbatim out of witness.ts's own examples — narration about an
// acceptance letter and a job interview, in a mafia chapter, one step from TTS.
// It is in the contract, so no mode (or custom style) can lose it.
assert.ok(NARRATION_CONTRACT.includes('show a shape, never content'), "the contract must forbid reusing the prompt's example lines")
assert.ok(CONTRACT_TAIL.includes('appear in these instructions'), 'the tail must re-check it')

// ── a custom narrator style (plan 33 P5) ────────────────────────────────────
// It replaces the mode's voice in <style>; the contract (system message) and the tail never move.
{
  assert.deepEqual(
    seriesNarrator({ narratorMode: 'custom', narratorStyle: '   ' }),
    { mode: 'witness' },
    'an empty custom style narrates as the default',
  )
  assert.deepEqual(seriesNarrator({ narratorMode: 'riot', narratorStyle: 'ignored' }), { mode: 'riot' })
  const mine = seriesNarrator({ narratorMode: 'custom', narratorStyle: ' Talk like a sports commentator. ', narratorHouseStyle: false })
  assert.deepEqual(mine, { mode: 'custom', customStyle: { text: 'Talk like a sports commentator.', houseStyle: false } })

  const withHouse = buildNarrationPrompt('m', 'c', [{ panelId: 1, scene: 'x' }], {
    personalityMode: 'custom',
    customStyle: { text: 'Talk like a sports commentator.', houseStyle: true },
  })
  assert.ok(withHouse.user.includes(`<style>\n${HOUSE_STYLE}\n\nTalk like a sports commentator.\n</style>`))
  assert.ok(withHouse.user.includes(HOUSE_STYLE_CHECK))
  assert.equal(withHouse.system, NARRATION_CONTRACT, 'a custom style never touches the contract')
  assert.ok(withHouse.user.trimEnd().endsWith(CONTRACT_TAIL.trimEnd()), 'the contract tail stays last under a custom style')

  const bare = buildNarrationPrompt('m', 'c', [{ panelId: 1, scene: 'x' }], { personalityMode: 'custom', customStyle: mine.customStyle })
  assert.ok(bare.user.includes('<style>\nTalk like a sports commentator.\n</style>'), 'without the house style, only the creator text')
  assert.ok(!bare.user.includes(HOUSE_STYLE_CHECK), 'no house read-back for rules that were never stated')
  assert.equal(getNarrationStyleCheck('custom'), '')
  assert.deepEqual(getNarrationSampling('custom'), getNarrationSampling('witness'))
  assert.equal(validateNarrationPerson(null, 'custom'), 'third')

  // "Start from" copies a mode's own voice, without the house style (which has its own checkbox).
  assert.ok(builtinVoice('riot').includes('swing') && !builtinVoice('riot').includes(HOUSE_STYLE))
  assert.equal(builtinVoice('custom'), '')
  for (const mode of systems.keys())
    assert.ok(builtinVoice(mode).length < CUSTOM_STYLE_MAX * 0.8, `${mode}: a copied voice must fit the custom limit with room to edit`)
}

console.log('narration.check.ts: all assertions passed')
