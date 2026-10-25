/**
 * YouTube subtitles file format (main/features/video/srt.ts): timestamps, offsets, the .srt text itself.
 * Cue building is pinned in cues.check.ts.
 */
import assert from 'node:assert/strict'
import { formatSrtTime, offsetCues, toSrt } from '../../main/features/video/srt'

// --- timestamps ------------------------------------------------------------

assert.equal(formatSrtTime(0), '00:00:00,000')
assert.equal(formatSrtTime(61.5), '00:01:01,500')
assert.equal(formatSrtTime(3723.042), '01:02:03,042')
assert.equal(formatSrtTime(59.9996), '00:01:00,000', 'rounding must carry, not print ,1000')
assert.equal(formatSrtTime(-3), '00:00:00,000')

// --- offsets and the file itself ----------------------------------------------

assert.deepEqual(offsetCues([{ start: 1, end: 2, text: 'x' }], 60), [{ start: 61, end: 62, text: 'x' }])
assert.equal(
  toSrt([
    { start: 0.5, end: 2.5, text: 'She runs.' },
    { start: 3.5, end: 6.5, text: 'He waits\nalone.' },
  ]),
  '1\n00:00:00,500 --> 00:00:02,500\nShe runs.\n\n2\n00:00:03,500 --> 00:00:06,500\nHe waits\nalone.\n',
)
assert.equal(
  toSrt([
    { start: 1, end: 1, text: 'zero length' },
    { start: 2, end: 3, text: 'kept' },
  ]),
  '1\n00:00:02,000 --> 00:00:03,000\nkept\n',
  'a zero-length cue must be dropped and the rest renumbered',
)

console.log('srt.check.ts OK')
