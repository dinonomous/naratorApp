import assert from 'node:assert/strict'
import { EMOTIONS } from '../../main/features/narration/pacing/config'
import { applyChunkPacing, smoothSpeeds } from '../../main/features/narration/pacing/pacing'
import { DEFAULT_VOICE_PROFILE, normalizeProfile, profileKey, profileProblem, voiceSummary } from '../../main/features/tts/voiceProfile'
import { ENGINE_SPECS, PROFILE_ENGINES } from '../../main/features/tts/engines/specs'
import { KOKORO_VOICES, describeVoice } from '../../main/features/tts/engines/kokoro/spec'
import { lineStability } from '../../main/features/tts/engines/elevenlabs/spec'
import { DEFAULT_LANGUAGE, getLanguage } from '../../main/shared/language'

// The default profile IS the hardcoded pacing it replaced: every emotion x intensity x line length
// gives the same speed, tension and pause as before (plan 19 — an untouched install sounds the same).
const lines = ['', 'Go.', 'He turns and walks away without a word.', Array(30).fill('word').join(' ')]
for (const emotion of [...EMOTIONS, 'unknown']) {
  for (let i = 0; i <= 10; i++) {
    for (const line of lines) {
      assert.deepEqual(
        applyChunkPacing(emotion, i / 10, line, DEFAULT_VOICE_PROFILE),
        applyChunkPacing(emotion, i / 10, line),
        `${emotion} ${i / 10} "${line.slice(0, 12)}"`,
      )
    }
  }
}

// Nothing stored = the default; the defaults survive their own clamp unchanged.
assert.deepEqual(normalizeProfile(undefined), DEFAULT_VOICE_PROFILE)
assert.deepEqual(normalizeProfile(JSON.parse(JSON.stringify(DEFAULT_VOICE_PROFILE))), DEFAULT_VOICE_PROFILE)

// The overall speed coefficient scales every spoken line; the pause coefficient every pre-roll.
{
  const fast = normalizeProfile({ speed: 1.5 })
  const base = applyChunkPacing('neutral', 0.5, 'He turns and walks away without a word.')
  const sped = applyChunkPacing('neutral', 0.5, 'He turns and walks away without a word.', fast)
  // Rounded once, after scaling, so within a rounding step of 1.5x the rounded base.
  assert.ok(Math.abs(sped.voiceSpeed - base.voiceSpeed * 1.5) <= 0.011, `${sped.voiceSpeed} vs ${base.voiceSpeed} x 1.5`)
  const quiet = applyChunkPacing('sadness', 1, 'Gone.', normalizeProfile({ pause: 0 }))
  assert.equal(quiet.voicePause, 0, 'pause 0 removes pre-roll pauses')
}

// A per-emotion edit applies to that emotion only.
{
  const p = normalizeProfile({ emotions: { sadness: { speed: { base: 0.7, slope: 0, limit: 0.7 } } } })
  assert.equal(applyChunkPacing('sadness', 0.2, 'She cries quietly by the window tonight.', p).voiceSpeed, 0.7)
  assert.deepEqual(p.emotions.hype, DEFAULT_VOICE_PROFILE.emotions.hype)
  assert.deepEqual(p.emotions.sadness.pause, DEFAULT_VOICE_PROFILE.emotions.sadness.pause, 'unset fields keep the default')
}

// Anything unsafe is clamped or replaced, never passed to the synthesizer.
{
  const p = normalizeProfile({
    speed: 9,
    pause: -1,
    kokoro: { baseVoice: 'zz_nobody', blendPower: 'x' },
    emotions: { hype: { tension: 5 } },
  })
  assert.equal(p.speed, 2)
  assert.equal(p.pause, 0)
  assert.equal(p.kokoro.baseVoice, DEFAULT_VOICE_PROFILE.kokoro.baseVoice)
  assert.equal(p.kokoro.blendPower, DEFAULT_VOICE_PROFILE.kokoro.blendPower)
  assert.equal(p.emotions.hype.tension, 1)
  assert.equal(normalizeProfile({ emotions: { neutral: { pause: null } } }).emotions.neutral.pause, null, 'no pause is a choice, kept')
}

/** The default profile's key before `kokoro.mix` existed: audio voiced then must stay current. */
const KEY_BEFORE_MIX_SWITCH = 'cded3223'

// The key changes with anything audible and is stable otherwise.
assert.equal(profileKey(DEFAULT_VOICE_PROFILE), profileKey(normalizeProfile({})))
assert.notEqual(profileKey(DEFAULT_VOICE_PROFILE), profileKey(normalizeProfile({ kokoro: { baseVoice: 'bf_emma' } })))
assert.notEqual(
  profileKey(DEFAULT_VOICE_PROFILE),
  profileKey(normalizeProfile({ engine: 'openrouter' })),
  'switching engine is an audible change',
)
assert.equal(
  profileKey(DEFAULT_VOICE_PROFILE),
  profileKey(normalizeProfile({ openrouter: { model: 'elevenlabs/eleven-v3', voice: 'george' } })),
  "the unused engine's block is not audible",
)
assert.equal(normalizeProfile({ kokoro: { mix: 'no' } }).kokoro.mix, true, 'a non-boolean mix falls back to on')
assert.notEqual(profileKey(DEFAULT_VOICE_PROFILE), profileKey(normalizeProfile({ kokoro: { mix: false } })), 'mix off is audible')
assert.equal(profileKey(DEFAULT_VOICE_PROFILE), KEY_BEFORE_MIX_SWITCH, 'adding the mix switch must not mark existing audio stale')

// The engine is one of the offered ones; OpenRouter's block is trimmed text, defaults filling the gaps.
{
  assert.equal(normalizeProfile({ engine: 'sarvam' }).engine, 'kokoro', 'sarvam is a developer setting, not a profile choice')
  const or = normalizeProfile({
    engine: 'openrouter',
    openrouter: { model: '  openai/gpt-4o-mini-tts ', voice: 'alloy', instructions: { hype: 'Shout it!' } },
  })
  assert.deepEqual(or.openrouter, { model: 'openai/gpt-4o-mini-tts', voice: 'alloy' }, 'trimmed; a saved instructions block is dropped')
}
assert.match(profileKey(DEFAULT_VOICE_PROFILE), /^[0-9a-f]{8}$/)

assert.equal(KOKORO_VOICES.length, 28)
assert.deepEqual(describeVoice('bm_george'), { name: 'George', kind: 'British male' })
assert.deepEqual(describeVoice('af_heart'), { name: 'Heart', kind: 'American female' })

const en = getLanguage(DEFAULT_LANGUAGE)

// A voice that can't speak is caught by one rule (editor, API and TTS stage all read it).
assert.equal(profileProblem(DEFAULT_VOICE_PROFILE, en), null)
assert.match(profileProblem(normalizeProfile({ engine: 'openrouter' }), en)!, /OpenRouter speech model/, 'OpenRouter with no model chosen')
assert.match(
  profileProblem(normalizeProfile({ engine: 'openrouter', openrouter: { model: 'fish-audio/s2.1-pro-free:free' } }), en)!,
  /Choose a voice/,
  'no voice = a random speaker per line',
)
assert.equal(
  profileProblem(normalizeProfile({ engine: 'openrouter', openrouter: { model: 'elevenlabs/eleven-v3', voice: 'george' } }), en),
  null,
)

// Every engine speaks English, and each lists the languages it can speak.
const chosen = { openrouter: { model: 'm', voice: 'v' }, elevenlabs: { voiceId: 'v' } }
for (const id of PROFILE_ENGINES) {
  assert.ok(ENGINE_SPECS[id].languages.includes('en'), `${id} lists en`)
  assert.equal(profileProblem({ ...normalizeProfile(chosen), engine: id }, en), null, `${id} speaks English`)
}
// A language the engine does not list is refused, naming the engine and the language. (A made-up spec: the
// registry holds English only.)
const other = { ...en, code: 'xx', name: 'Testish' }
for (const id of PROFILE_ENGINES) {
  assert.equal(
    profileProblem({ ...normalizeProfile(chosen), engine: id }, other),
    `${ENGINE_SPECS[id].name} can't speak Testish. Choose a voice engine that can.`,
  )
}

// ElevenLabs (plan 35): the block is clamped, a voice is required, the voice's name is not audible.
{
  const p = normalizeProfile({ engine: 'elevenlabs', elevenlabs: { voiceId: ' abc ', voiceName: 'George', stability: 7, style: 'x' } })
  assert.deepEqual(p.elevenlabs, {
    model: 'eleven_multilingual_v2',
    voiceId: 'abc',
    voiceName: 'George',
    stability: 1,
    similarity: 0.75,
    style: 0,
  })
  assert.match(profileProblem(normalizeProfile({ engine: 'elevenlabs' }), en)!, /ElevenLabs voice/)
  assert.match(
    profileProblem(normalizeProfile({ engine: 'elevenlabs', elevenlabs: { model: ' ', voiceId: 'v' } }), en)!,
    /ElevenLabs model/,
  )
  assert.equal(profileProblem(p, en), null)
  assert.equal(profileKey(p), profileKey({ ...p, elevenlabs: { ...p.elevenlabs, voiceName: 'Renamed' } }), 'a rename is not audible')
  assert.notEqual(profileKey(p), profileKey({ ...p, elevenlabs: { ...p.elevenlabs, voiceId: 'other' } }))
  assert.equal(profileKey(DEFAULT_VOICE_PROFILE), profileKey({ ...DEFAULT_VOICE_PROFILE, elevenlabs: p.elevenlabs }), 'unused block')
  assert.deepEqual(voiceSummary(p), { name: 'George', detail: 'eleven_multilingual_v2' })

  // Emotion lowers stability (more expressive), never below 0 or above the resting value; v3 snaps to its presets.
  const s = p.elevenlabs.stability === 1 ? { ...p.elevenlabs, stability: 0.5 } : p.elevenlabs
  assert.equal(lineStability(s, 0), 0.5)
  assert.ok(Math.abs(lineStability(s, 1) - 0.2) < 1e-9)
  assert.equal(lineStability(s, 5), lineStability(s, 1), 'tension is clamped to 0-1')
  assert.equal(lineStability({ ...s, model: 'eleven_v3' }, 0.3), 0.5)
  assert.equal(lineStability({ ...s, model: 'eleven_v3', stability: 0.2 }, 1), 0)
}
assert.deepEqual(voiceSummary(DEFAULT_VOICE_PROFILE), { name: 'Adam', detail: 'American male' })

// Panel-to-panel speed: the measured worst drop (1.08 -> 0.82) eases down over several panels, never more than one
// step at a cut, at any slider level; speeds already within a step are left exactly as they were.
for (const slider of [1, 1.2, 0.7]) {
  const raw = [1.08, 0.82, 0.82, 0.82, 0.82, 0.82, 0.82, 0.82, 1.1].map((s) => s * slider)
  const eased = smoothSpeeds(raw, 0.05)
  for (let i = 1; i < eased.length; i++)
    assert.ok(Math.abs(eased[i] / eased[i - 1] - 1) <= 0.05 + 0.01, `step ${i} at ${slider}x: ${eased}`)
  assert.ok(Math.abs(eased[7] - 0.82 * slider) < 0.01, `a long sad run reaches its own pace: ${eased}`)
}
assert.deepEqual(smoothSpeeds([0.96, 0.94, 0.96, 0.98], 0.05), [0.96, 0.94, 0.96, 0.98])
assert.deepEqual(smoothSpeeds([]), [])

console.log('voiceProfile.check: ok')
