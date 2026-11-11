/**
 * shared/media/loudness.ts: the report parser on a REAL loudnorm capture (ffmpeg 8, a -7.5 LUFS master), and the
 * gain maths that sets every source against the narration. The point of the module, pinned last: a hot master and
 * a quiet track land at the same distance under the voice.
 */
import assert from 'node:assert/strict'
import {
  MIX_LEVELS,
  segmentGainExpr,
  levelGain,
  masterFilter,
  limiterGainDb,
  limiterFilter,
  correctedGainDb,
  MASTER_LIMITER,
  needsMastering,
  parseLoudnorm,
  voiceCorrection,
  type Loudness,
} from '../../main/shared/media/loudness'

const REPORT = `[Parsed_loudnorm_0 @ 0x7f3c2c004a40]
{
	"input_i" : "-7.52",
	"input_tp" : "0.31",
	"input_lra" : "4.10",
	"input_thresh" : "-17.71",
	"output_i" : "-24.36",
	"output_tp" : "-15.31",
	"output_lra" : "3.60",
	"output_thresh" : "-34.53",
	"normalization_type" : "dynamic",
	"target_offset" : "0.36"
}`

const hot = parseLoudnorm(REPORT)
assert.deepEqual(hot, { integratedLufs: -7.52, truePeakDb: 0.31, rangeLu: 4.1, thresholdLufs: -17.71 }, 'reads input_*, never output_*')
assert.deepEqual(
  parseLoudnorm('"input_i" : "-inf",\n"input_tp" : "-inf"'),
  { integratedLufs: null, truePeakDb: null, rangeLu: null, thresholdLufs: null },
  'silence and missing keys are no number',
)

const db = (gain: number) => 20 * Math.log10(gain)
const voice = MIX_LEVELS.voiceReferenceLufs

// A source lands its role's LU under the voice.
type Source = Pick<Loudness, 'integratedLufs' | 'truePeakDb'>
const quiet: Source = { integratedLufs: -26, truePeakDb: -12 }
const sources: Source[] = [hot, quiet]
for (const role of ['music', 'sfx'] as const) {
  for (const source of sources) {
    const after: number = source.integratedLufs! + db(levelGain(source, role)!)
    assert.ok(Math.abs(after - (voice - MIX_LEVELS.below[role])) < 1e-9, `${role} from ${source.integratedLufs} lands at ${after}`)
  }
}

// The ratio is to the MEASURED voice when there is one.
assert.ok(Math.abs(db(levelGain(hot, 'music', -16)!) - (-16 - 14 + 7.52)) < 1e-9)

// A boost never pushes a peak over the ceiling; a cut is never limited.
const peaky = { integratedLufs: -40, truePeakDb: -3 }
assert.ok(Math.abs(db(levelGain(peaky, 'sfx')!) - (MIX_LEVELS.ceilingDbtp - -3)) < 1e-9, 'boost capped at the ceiling')
assert.ok(levelGain(hot, 'sfx')! < 1, 'a hot source is still turned down despite its 0.31 dBTP peak')
assert.equal(levelGain({ integratedLufs: null, truePeakDb: null }, 'music'), null, 'unmeasured: the caller falls back')

// Correction for a bed levelled against the reference voice.
assert.equal(voiceCorrection({ integratedLufs: null }), 1)
assert.equal(voiceCorrection({ integratedLufs: voice }), 1)
assert.ok(Math.abs(db(voiceCorrection({ integratedLufs: voice - 3 })) + 3) < 1e-9, 'a voice 3 dB quieter takes the bed down 3 dB')

// Two-pass master: pass one's numbers go back, linear; without them it is plain one-pass.
assert.equal(
  masterFilter(hot, { lufs: -14, truePeakDb: -1.5 }),
  'loudnorm=I=-14:TP=-1.5:LRA=20:measured_I=-7.52:measured_TP=0.31:measured_LRA=4.1:measured_thresh=-17.71:linear=true',
)
assert.equal(masterFilter({ ...hot, thresholdLufs: null }, { lufs: -14, truePeakDb: -1.5 }), 'loudnorm=I=-14:TP=-1.5:LRA=20')

// A boost that would push the true peak past the target is a fixed gain + the limiter, never loudnorm's dynamic fallback.
{
  const quietVoice = { integratedLufs: -21.37, truePeakDb: -2.35, rangeLu: 6, thresholdLufs: -31.5 }
  assert.equal(masterFilter(quietVoice, { lufs: -14, truePeakDb: -1.5 }), `volume=7.37dB,${MASTER_LIMITER}`, '-2.35 + 7.37 = +5 dBTP')
  // just under the line stays on loudnorm, just over goes to the gain
  assert.ok(masterFilter({ ...quietVoice, truePeakDb: -8.9 }, { lufs: -14, truePeakDb: -1.5 }).startsWith('loudnorm='))
  assert.ok(masterFilter({ ...quietVoice, truePeakDb: -8.8 }, { lufs: -14, truePeakDb: -1.5 }).startsWith('volume='))
  assert.equal(db(levelGain({ integratedLufs: -5.99, truePeakDb: null }, 'short-music', -21.4)!).toFixed(1), '-18.4', 'v5: gain 0.12')
  assert.equal(MIX_LEVELS.below.music, 14, 'the long video bed is unchanged')
}

// The limiter's second pass: the residual goes back into the gain, only when it matters.
{
  const target = { lufs: -14, truePeakDb: -1.5 }
  const voice = { integratedLufs: -21.37, truePeakDb: -2.35, rangeLu: 6, thresholdLufs: -31.5 }
  assert.ok(Math.abs(limiterGainDb(voice, target)! - 7.37) < 1e-9)
  assert.equal(limiterGainDb(hot, target), null, 'a cut stays on loudnorm')
  assert.equal(limiterGainDb({ ...voice, truePeakDb: null }, target), null)
  const fixed = correctedGainDb(7.37, { integratedLufs: -14.89 }, -14)!
  assert.ok(Math.abs(fixed - 8.26) < 1e-9, 'measured 0.89 LU low -> 0.89 dB more gain')
  assert.equal(correctedGainDb(7.37, { integratedLufs: -14.25 }, -14), null, 'within 0.3 LU: no second pass')
  assert.ok(correctedGainDb(7.37, { integratedLufs: -13.6 }, -14)! < 7.37, 'too loud pulls the gain back')
  assert.equal(correctedGainDb(7.37, { integratedLufs: null }, -14), null)
  assert.equal(limiterFilter(8.26), `volume=8.26dB,${MASTER_LIMITER}`)
}

// The whole point: a -7.5 LUFS master and a -26 LUFS track end up within 1 LU of each other under the same voice.
const levelled = sources.map((s) => s.integratedLufs! + db(levelGain(s, 'music')!))
assert.ok(Math.abs(levelled[0] - levelled[1]) < 1, `hot and quiet beds sit together: ${levelled.join(' vs ')}`)

// Which stored videos get re-mastered before a range concat.
assert.equal(needsMastering({ integratedLufs: -14.8 }), false, 'within 1 LU: used as is')
assert.equal(needsMastering({ integratedLufs: -21 }), true, '7 LU under: mastered')
assert.equal(needsMastering({ integratedLufs: null }), false, 'unmeasurable: left alone')

// Piecewise gain by time, evaluated the way ffmpeg would (if/lt only).
const gainAt = (expr: string, t: number): number =>
  new Function('iff', 'lt', 't', `return ${expr.replace(/\bif\(/g, 'iff(')}`)(
    (c: number, a: number, b: number) => (c ? a : b),
    (x: number, y: number) => (x < y ? 1 : 0),
    t,
  )
const seg = segmentGainExpr([
  { seconds: 30, gainDb: 6 },
  { seconds: 20, gainDb: 0 },
  { seconds: 10, gainDb: -6 },
])
assert.ok(Math.abs(db(gainAt(seg, 0)) - 6) < 0.01 && Math.abs(db(gainAt(seg, 29.99)) - 6) < 0.01, 'first segment')
assert.ok(Math.abs(db(gainAt(seg, 30))) < 0.01 && Math.abs(db(gainAt(seg, 49.99))) < 0.01, 'boundary at 30 s opens the second')
assert.ok(Math.abs(db(gainAt(seg, 50)) + 6) < 0.01 && Math.abs(db(gainAt(seg, 9999)) + 6) < 0.01, 'last segment runs to the end')
assert.equal(
  segmentGainExpr([
    { seconds: 30, gainDb: 0 },
    { seconds: 5, gainDb: 0 },
  ]),
  '1',
  'all zero: unity',
)
assert.equal(MASTER_LIMITER, 'alimiter=limit=0.7943:level=disabled')

console.log('loudness.check: OK')
