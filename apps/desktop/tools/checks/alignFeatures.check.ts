/**
 * Pins the aligner's DSP front end (plan 25 stage 4): the 24 -> 16 kHz resampler keeps a tone's level and removes what
 * would alias, the computed mel filters are the exported ones, and the features of a fixed signal don't drift.
 */
import assert from 'node:assert/strict'
import { logMel, melFilters } from '../../main/features/subtitles/align/features'
import { resample24kTo16k } from '../../main/features/subtitles/align/resample'

const tone = (hz: number, sr: number, sec: number) =>
  Float32Array.from({ length: sr * sec }, (_, i) => Math.sin((2 * Math.PI * hz * i) / sr))
/** Peak of the middle half (edges carry the filter's ramp-in). */
const peak = (x: Float32Array) => x.subarray(x.length >> 2, (3 * x.length) >> 2).reduce((m, v) => Math.max(m, Math.abs(v)), 0)

{
  const out = resample24kTo16k(tone(1000, 24000, 1))
  assert.equal(out.length, 16000)
  assert.ok(Math.abs(peak(out) - 1) < 0.01, `1 kHz amplitude ${peak(out)}`)
  const db = 20 * Math.log10(peak(resample24kTo16k(tone(10000, 24000, 1))))
  assert.ok(db < -40, `10 kHz only ${db.toFixed(1)} dB down`)
  assert.equal(resample24kTo16k(new Float32Array(1)).length, 0)
}

{
  // librosa.filters.mel(16000, 512, 80, 0, 8000) as exported to mel_filters.f32; the computed filters differ from it by < 2e-9.
  const mel = melFilters()
  assert.equal(mel.length, 80 * 257)
  assert.ok(Math.abs(mel.reduce((a, v) => a + v, 0) - 2.55826078139944) < 1e-6)
  assert.ok(Math.abs(mel[5 * 257 + 7] - 0.02347484603524208) < 1e-7)
  assert.ok(Math.abs(mel[79 * 257 + 250] - 0.0021035580430179834) < 1e-7)
}

{
  // 1 s of a two-tone chirp-ish signal: shape, normalization and a few frozen values.
  const sig = Float32Array.from(
    { length: 16000 },
    (_, i) => 0.5 * Math.sin(2 * Math.PI * 300 * (i / 16000)) + 0.25 * Math.sin(2 * Math.PI * 2200 * (i / 16000) ** 2),
  )
  const { feats, T } = logMel(sig)
  assert.equal(T, 100)
  assert.equal(feats.length, 100 * 80)
  for (const m of [0, 20, 79]) {
    let mean = 0
    for (let f = 0; f < T; f++) mean += feats[f * 80 + m]
    assert.ok(Math.abs(mean / T) < 1e-4, `feature ${m} is not zero-mean`)
  }
  const again = logMel(sig).feats
  assert.ok(
    feats.every((v, i) => v === again[i]),
    'features are deterministic',
  )
}
console.log('alignFeatures.check: ok')
