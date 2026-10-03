/**
 * YouTube subtitles (main/features/video/srt.ts). Every failure here is SILENT
 * in the app — the file saves, YouTube accepts it, the captions are just late —
 * so the timing rule is pinned: ONE cue per narrated panel, from the end of its
 * pause to the end of its speech, on the same plan the render uses.
 *
 * The regression this guards: splitting a long panel into several cues timed
 * by character count, which measured a median 1.2 s off the real speech on
 * chapter 31 — the "out of sync" the user reported.
 */
import assert from 'node:assert/strict'
import { planClips } from '../../main/features/video/clipPlan'
import { cuesFromClips, formatSrtTime, offsetCues, toSrt } from '../../main/features/video/srt'

// --- timestamps ------------------------------------------------------------

assert.equal(formatSrtTime(0), '00:00:00,000')
assert.equal(formatSrtTime(61.5), '00:01:01,500')
assert.equal(formatSrtTime(3723.042), '01:02:03,042')
assert.equal(formatSrtTime(59.9996), '00:01:00,000', 'rounding must carry, not print ,1000')
assert.equal(formatSrtTime(-3), '00:00:00,000')

// --- one cue per panel, on the render's own plan ------------------------------

const long =
  'The door slammed behind her before she could turn around. Davina froze, the letter still warm in her hand, ' +
  'and for the first time since she had arrived at the manor she understood exactly what Gabriel had been hiding.'

const { clips } = planClips([
  {
    panelId: 1,
    panelIndex: 0,
    narration: 'She runs.',
    emotion: 'tension',
    audioDurationSeconds: 2,
    appliedPause: 0.5,
    hasBbox: true,
    effect: '',
  },
  { panelId: 2, panelIndex: 1, narration: '', emotion: null, audioDurationSeconds: null, appliedPause: null, hasBbox: true, effect: '' },
  {
    panelId: 3,
    panelIndex: 2,
    narration: 'He [waits](+2) *alone*.',
    emotion: 'sadness',
    audioDurationSeconds: 3,
    appliedPause: 1,
    hasBbox: true,
    effect: '',
  },
  {
    panelId: 4,
    panelIndex: 3,
    narration: long,
    emotion: 'tension',
    audioDurationSeconds: 11.2,
    appliedPause: 0.3,
    hasBbox: true,
    effect: '',
  },
])
const text = new Map([
  [1, 'She runs.'],
  [3, 'He [waits](+2) *alone*.'],
  [4, long],
])
const cues = cuesFromClips(clips, text)
assert.deepEqual(
  cues.map((c) => [c.start, c.end, c.text]),
  [
    // Speech starts after the pause; the cut panel takes no screen time.
    [0.5, 2.5, 'She runs.'],
    [3.5, 6.5, 'He waits alone.'],
    // A long panel stays ONE cue spanning exactly its speech — never split on a guess.
    [6.8, 18, long],
  ],
)
assert.ok(!cues.some((c) => /[[\]()*]/.test(c.text)), 'TTS markup leaked into a caption')
for (let i = 0; i < cues.length; i++) {
  assert.equal(cues[i].end, clips[i].start + clips[i].duration, 'a cue must end exactly when its panel does')
}

// --- offsets and the file itself ----------------------------------------------

assert.deepEqual(offsetCues([{ start: 1, end: 2, text: 'x' }], 60), [{ start: 61, end: 62, text: 'x' }])
assert.equal(toSrt(cues.slice(0, 2)), '1\n00:00:00,500 --> 00:00:02,500\nShe runs.\n\n2\n00:00:03,500 --> 00:00:06,500\nHe waits alone.\n')
assert.equal(
  toSrt([
    { start: 1, end: 1, text: 'zero length' },
    { start: 2, end: 3, text: 'kept' },
  ]),
  '1\n00:00:02,000 --> 00:00:03,000\nkept\n',
  'a zero-length cue must be dropped and the rest renumbered',
)

console.log('srt.check.ts OK')
