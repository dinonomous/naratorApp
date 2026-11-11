/**
 * The analysis parser reads ffmpeg's own report, which is a human-readable
 * stream with three filters interleaved in it — a shape no typechecker can
 * vouch for, and one that decides how loud every bed in every chapter plays.
 *
 * The sample below is REAL captured output (ffmpeg 8.0.1) for a file built to
 * be awkward: two seconds of silence, twenty of tone, three more of silence.
 * Anchoring on it is what proves the regexes pick `RMS level dB` rather than
 * the `RMS peak dB` line directly under it, and the silence pair at the head
 * rather than the one at the tail.
 */
import assert from 'node:assert/strict'
import { bedGain, computeEnergy, parseMusicAnalysis } from '../../main/features/music/measure'
import { MUSIC } from '../../main/features/music/music.config'
import { MIX_LEVELS } from '../../main/shared/media/loudness'

const SAMPLE = `Input #0, mp3, from 'padded.mp3':
  Metadata:
    encoder         : Lavf62.3.100
  Duration: 00:00:25.00, start: 0.025057, bitrate: 96 kb/s
  Stream #0:0: Audio: mp3 (mp3float), 44100 Hz, stereo, fltp, 96 kb/s, start 0.025057
    Metadata:
      encoder         : Lavc62.11
Stream mapping:
  Stream #0:0 -> #0:0 (mp3 (mp3float) -> pcm_s16le (native))
Press [q] to stop, [?] for help
[silencedetect @ 0x7e7e540046c0] silence_start: 0
[silencedetect @ 0x7e7e540046c0] silence_end: 2.000068 | silence_duration: 2.000068
Output #0, null, to 'pipe:':
  Metadata:
    encoder         : Lavf62.3.100
  Stream #0:0: Audio: pcm_s16le, 192000 Hz, stereo, s16, 6144 kb/s
    Metadata:
      encoder         : Lavc62.11.100 pcm_s16le
[silencedetect @ 0x7e7e540046c0] silence_start: 22
[silencedetect @ 0x7e7e540046c0] silence_end: 25.000249 | silence_duration: 3.000249
[Parsed_loudnorm_2 @ 0x7e7e54004ac0] 
{
	"input_i" : "-22.51",
	"input_tp" : "-20.72",
	"input_lra" : "1.70",
	"input_thresh" : "-32.53",
	"output_i" : "-23.86",
	"output_tp" : "-18.76",
	"output_lra" : "1.90",
	"output_thresh" : "-33.88",
	"normalization_type" : "dynamic",
	"target_offset" : "-0.14"
}
[Parsed_astats_1 @ 0x7e7e54004840] Overall
[Parsed_astats_1 @ 0x7e7e54004840] DC offset: -0.002959
[Parsed_astats_1 @ 0x7e7e54004840] Min level: -0.091851
[Parsed_astats_1 @ 0x7e7e54004840] Max level: 0.084041
[Parsed_astats_1 @ 0x7e7e54004840] Min difference: 0.000000
[Parsed_astats_1 @ 0x7e7e54004840] Max difference: 0.009683
[Parsed_astats_1 @ 0x7e7e54004840] Mean difference: 0.001845
[Parsed_astats_1 @ 0x7e7e54004840] RMS difference: 0.002691
[Parsed_astats_1 @ 0x7e7e54004840] Peak level dB: -20.738332
[Parsed_astats_1 @ 0x7e7e54004840] RMS level dB: -25.439176
[Parsed_astats_1 @ 0x7e7e54004840] RMS peak dB: -24.413134
[Parsed_astats_1 @ 0x7e7e54004840] RMS through dB: -inf
[Parsed_astats_1 @ 0x7e7e54004840] Flat factor: 0.000000
[Parsed_astats_1 @ 0x7e7e54004840] Peak count: 2.000000
[Parsed_astats_1 @ 0x7e7e54004840] Abs Peak count: 1.000000
[Parsed_astats_1 @ 0x7e7e54004840] Noise floor dB: -inf
[Parsed_astats_1 @ 0x7e7e54004840] Noise floor count: 214616.000000
[Parsed_astats_1 @ 0x7e7e54004840] Entropy: 0.591841
[Parsed_astats_1 @ 0x7e7e54004840] Bit depth: 28/32/32/32
[Parsed_astats_1 @ 0x7e7e54004840] Number of samples: 1102511
[Parsed_astats_1 @ 0x7e7e54004840] Number of NaNs: 0.000000
[Parsed_astats_1 @ 0x7e7e54004840] Number of Infs: 0.000000
[Parsed_astats_1 @ 0x7e7e54004840] Number of denormals: 0.000000
[out#0/null @ 0x5a49922f8400] video:0KiB audio:18750KiB subtitle:0KiB other streams:0KiB global headers:0KiB muxing overhead: unknown
size=N/A time=00:00:25.10 bitrate=N/A speed=47.6x elapsed=0:00:00.52    `

// ── The captured run ───────────────────────────────────────────────────────
{
  const m = parseMusicAnalysis(SAMPLE, 25)

  assert.equal(m.loudnessLufs, -22.51, 'integrated loudness comes from loudnorm json')
  assert.equal(m.loudnessRange, 1.7)
  assert.equal(m.truePeakDb, -20.72)
  assert.equal(m.rmsDb, -25.439176, 'RMS level, NOT the RMS peak line beneath it')
  assert.equal(m.peakDb, -20.738332)
  assert.equal(m.entropy, 0.591841)
  assert.equal(m.durationSeconds, 25)

  // 2s of silence at the head, 3s at the tail: the cue starts at 2 and a loop
  // seams at 22, so a repeat never replays the gap.
  assert.ok(Math.abs(m.leadInSeconds - 2) < 0.01, `lead-in ${m.leadInSeconds}`)
  assert.ok(Math.abs(m.tailSeconds - 3) < 0.01, `tail ${m.tailSeconds}`)
  assert.ok(m.energy !== null && m.energy >= 0 && m.energy <= 1)
}

// ── A file that starts on sound has no lead-in ─────────────────────────────
{
  const noSilence = SAMPLE.split('\n')
    .filter((line) => !line.includes('silence_'))
    .join('\n')
  const m = parseMusicAnalysis(noSilence, 25)
  assert.equal(m.leadInSeconds, 0)
  assert.equal(m.tailSeconds, 0)
}

// A silence that only appears mid-file is neither a lead-in nor a tail.
{
  const middle = ['[silencedetect @ 0x0] silence_start: 10', '[silencedetect @ 0x0] silence_end: 12 | silence_duration: 2'].join('\n')
  const m = parseMusicAnalysis(middle, 25)
  assert.equal(m.leadInSeconds, 0, 'a gap in the middle is not a lead-in')
  assert.equal(m.tailSeconds, 0)
}

// An unterminated silence ran to the end of the file.
{
  const m = parseMusicAnalysis('[silencedetect @ 0x0] silence_start: 40', 60)
  assert.equal(m.tailSeconds, 20)
}

// A file that really is 29.5 seconds of nothing has a 29.5 second lead-in —
// that is the honest reading, and the planner is what refuses to loop the half
// second of music left (see musicPlan's minRegionSeconds).
{
  const m = parseMusicAnalysis(['silence_start: 0', 'silence_end: 29.5 | silence_duration: 29.5'].join('\n'), 30)
  assert.equal(m.leadInSeconds, 29.5)
  assert.equal(m.tailSeconds, 0)
}

// A file that is silent END TO END is the degenerate case: reporting a lead-in
// as long as the file would leave every consumer a zero-or-negative region.
{
  const m = parseMusicAnalysis(['silence_start: 0', 'silence_end: 30 | silence_duration: 30'].join('\n'), 30)
  assert.equal(m.leadInSeconds, 0)
  assert.equal(m.tailSeconds, 0)
}

// ── Missing and non-finite measurements ────────────────────────────────────
{
  // A silent file legitimately reports -inf; letting that through as a number
  // poisons every average downstream.
  const m = parseMusicAnalysis('RMS level dB: -inf\nPeak level dB: -inf\nEntropy: nan', 10)
  assert.equal(m.rmsDb, null)
  assert.equal(m.peakDb, null)
  assert.equal(m.entropy, null)
  assert.equal(m.energy, null, 'no energy without the numbers it is made of')
}
assert.equal(parseMusicAnalysis('', null).energy, null, 'empty output measures nothing')

// ── Energy ─────────────────────────────────────────────────────────────────
{
  const dense = computeEnergy({ loudnessLufs: -8, peakDb: 0, rmsDb: -6, entropy: 0.96 })
  const sparse = computeEnergy({ loudnessLufs: -28, peakDb: 0, rmsDb: -20, entropy: 0.55 })
  assert.ok(dense !== null && sparse !== null)
  assert.ok(dense > sparse, 'a loud, compressed, busy track reads as more energetic')
  assert.ok(dense <= 1 && sparse >= 0, 'the scale stays 0-1 for real inputs')
  // Beyond the calibrated range it clamps rather than running off.
  assert.equal(computeEnergy({ loudnessLufs: 0, peakDb: 0, rmsDb: 0, entropy: 2 }), 1)
  assert.equal(computeEnergy({ loudnessLufs: -80, peakDb: 0, rmsDb: -40, entropy: 0 }), 0)
  assert.equal(computeEnergy({ loudnessLufs: -8, peakDb: null, rmsDb: -6, entropy: 0.9 }), null)
}

// ── Bed gain ───────────────────────────────────────────────────────────────
// The whole reason for measuring: one hardcoded gain cannot serve a -8 LUFS
// master and a -26 LUFS ambient bed.
const BED_LUFS = MIX_LEVELS.voiceReferenceLufs - MIX_LEVELS.below.music
assert.equal(bedGain(BED_LUFS), 1, 'a track already at bed level plays as recorded')
// -8 LUFS is 27 LU over a -35 bed: a factor of ~22 down.
assert.ok(Math.abs(bedGain(-8) - 10 ** ((BED_LUFS + 8) / 20)) < 1e-9, `expected ~0.045, got ${bedGain(-8)}`)
assert.ok(bedGain(-8) < bedGain(-20), 'louder masters are turned down further')
assert.equal(bedGain(-90), MUSIC.gain.max, 'a near-silent file is not boosted past unity')
assert.equal(bedGain(null), MUSIC.gain.fallback, 'unmeasured falls back')
assert.ok(bedGain(0) >= MUSIC.gain.min, 'and nothing is scaled to inaudible')

console.log('musicAnalysis.check.ts: all assertions passed')
