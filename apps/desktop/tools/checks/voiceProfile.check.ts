import assert from 'node:assert/strict'
import { EMOTIONS } from '../../main/features/narration/pacing/config'
import { applyChunkPacing } from '../../main/features/narration/pacing/pacing'
import {
  DEFAULT_VOICE_PROFILE,
  KOKORO_VOICES,
  describeVoice,
  normalizeProfile,
  profileKey,
  profileProblem,
} from '../../main/features/tts/voiceProfile'
import { ENGINE_IDS, ENGINE_META } from '../../main/features/tts/engines/meta'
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

// Every engine speaks English, and each lists (sarvam is no profile choice yet, so the engine is set directly) the languages it can speak.
for (const id of ENGINE_IDS) {
  assert.ok(ENGINE_META[id].languages.includes('en'), `${id} lists en`)
  assert.equal(
    profileProblem({ ...normalizeProfile({ openrouter: { model: 'm', voice: 'v' } }), engine: id as 'kokoro' }, en),
    null,
    `${id} speaks English`,
  )
}
// A language the engine does not list is refused, naming the engine and the language. (A made-up spec: the
// registry holds English only.)
const other = { ...en, code: 'xx', name: 'Testish' }
for (const id of ENGINE_IDS) {
  assert.equal(
    profileProblem({ ...normalizeProfile({ openrouter: { model: 'm', voice: 'v' } }), engine: id as 'kokoro' }, other),
    `${ENGINE_META[id].name} can't speak Testish. Choose a voice engine that can.`,
  )
}

console.log('voiceProfile.check: ok')
