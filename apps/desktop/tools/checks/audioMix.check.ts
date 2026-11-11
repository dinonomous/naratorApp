/**
 * audioMix.ts is shared the same way scene.ts is: the editor schedules <audio>
 * elements from `layersAt`, the render builds an ffmpeg filter graph from
 * `mixFilterGraph`, and both describe the same sound. This pins the graph's
 * shape (a malformed one fails the whole chapter render, minutes in) and the
 * windowing the preview uses to decide what is audible.
 */
import assert from 'node:assert/strict'
import {
  gainAt,
  sourceTimeAt,
  layerDuration,
  layerEnd,
  layersAt,
  mixDuration,
  mixFilterGraph,
  trackCount,
  UNKNOWN_LAYER_SECONDS,
  type AudioLayerClip,
} from '../../main/features/video/audioMix'

// A declaration, not a `const` arrow: this file is semicolon-free, and a bare
// `{` block following an expression that ends in `})` re-parses as an arrow
// parameter list. A function declaration ends the statement unambiguously.
function layer(over: Partial<AudioLayerClip> & { id: number }): AudioLayerClip {
  return {
    start: 0,
    duration: 2,
    length: null,
    offset: 0,
    loopSeconds: null,
    fade: 0,
    gain: 1,
    track: 0,
    label: null,
    ...over,
  }
}

// ── Windowing (the preview's "what is sounding now") ───────────────────────
{
  const layers = [
    layer({ id: 1, start: 0, duration: 3 }),
    layer({ id: 2, start: 2, duration: 2 }), // overlaps 1 — the point of layers
    layer({ id: 3, start: 10, duration: 1, track: 1 }),
  ]

  assert.deepEqual(
    layersAt(layers, 0).map((a) => a.layer.id),
    [1],
  )
  assert.deepEqual(
    layersAt(layers, 2.5).map((a) => a.layer.id),
    [1, 2],
    'overlapping sounds both play',
  )
  assert.deepEqual(
    layersAt(layers, 3.5).map((a) => a.layer.id),
    [2],
  )
  assert.deepEqual(
    layersAt(layers, 5).map((a) => a.layer.id),
    [],
    'silence between cues',
  )

  // The offset is how far into its OWN file each sound should be.
  assert.equal(layersAt(layers, 2.5)[0].offset, 2.5)
  assert.equal(layersAt(layers, 2.5)[1].offset, 0.5)

  // A boundary is half-open: a sound ends exactly at start + duration.
  assert.equal(
    layersAt(layers, 3)
      .map((a) => a.layer.id)
      .includes(1),
    false,
  )
  assert.equal(layersAt(layers, 10).map((a) => a.layer.id)[0], 3)
}

// An unprobed sound still needs a length, or it would be invisible and silent.
{
  const unknown = layer({ id: 9, start: 4, duration: null })
  assert.equal(layerEnd(unknown), 4 + UNKNOWN_LAYER_SECONDS)
  assert.deepEqual(
    layersAt([unknown], 5).map((a) => a.layer.id),
    [9],
  )
}

// The timeline runs to whichever ends last — a sound may outlast the picture.
assert.equal(mixDuration(10, []), 10)
assert.equal(mixDuration(10, [layer({ id: 1, start: 12, duration: 3 })]), 15)
assert.equal(mixDuration(10, [layer({ id: 1, start: 1, duration: 3 })]), 10)

assert.equal(trackCount([]), 1)
assert.equal(trackCount([layer({ id: 1, track: 0 }), layer({ id: 2, track: 3 })]), 4)

// ── The filter graph ───────────────────────────────────────────────────────
assert.equal(mixFilterGraph([]), null, 'no layers means no extra ffmpeg pass at all')

{
  const graph = mixFilterGraph([layer({ id: 1, start: 1.5, gain: 1 }), layer({ id: 2, start: 0, gain: 0.5 })])
  assert.equal(
    graph,
    '[1:a]adelay=1500:all=1[l0];' +
      '[2:a]adelay=0:all=1,volume=0.5[l1];' +
      '[0:a][l0][l1]amix=inputs=3:normalize=0:dropout_transition=0[aout]',
  )
}

{
  // normalize=0 is load-bearing: amix's default divides by the input count, so
  // adding one SFX would halve the narration.
  const graph = mixFilterGraph([layer({ id: 1 })])!
  assert.ok(graph.includes('normalize=0'), 'the narration must keep its level')
  assert.ok(graph.includes('[0:a][l0]amix=inputs=2'), 'input 0 is the chapter audio')
  assert.ok(!graph.includes('volume='), 'unity gain adds no filter')
}

// Inputs are numbered from 1 in the order given — the caller passes the layer
// file paths in that same order, so a mismatch here plays the wrong sound.
{
  const layers = [layer({ id: 7 }), layer({ id: 8 }), layer({ id: 9 })]
  const graph = mixFilterGraph(layers)!
  layers.forEach((_, i) => {
    assert.ok(graph.includes(`[${i + 1}:a]`), `layer ${i} must read input ${i + 1}`)
    assert.ok(graph.includes(`[l${i}]`), `layer ${i} must be mixed in`)
  })
  assert.ok(graph.includes('amix=inputs=4'), 'chapter audio plus three layers')
}

// A negative start would make adelay reject the graph outright.
assert.ok(mixFilterGraph([layer({ id: 1, start: -5 })])!.includes('adelay=0:all=1'))

// ── Cropped cues (a music bed under a stretch of chapter) ─────────────────
{
  // The file is three minutes; the cue is forty seconds. What is heard is the
  // cue — anything else would run the bed over the next mood.
  const bed = layer({ id: 1, start: 10, duration: 180, length: 40 })
  assert.equal(layerDuration(bed), 40)
  assert.equal(layerEnd(bed), 50)
  assert.deepEqual(
    layersAt([bed], 49.9).map((a) => a.layer.id),
    [1],
  )
  assert.deepEqual(
    layersAt([bed], 50).map((a) => a.layer.id),
    [],
    'the crop ends the cue',
  )
  assert.equal(mixDuration(30, [bed]), 50)

  // A crop LONGER than the file still can't invent audio, but the plan already
  // clamps it — what matters here is that `length` wins when it is set, so an
  // unprobed source can't silently truncate a cue to UNKNOWN_LAYER_SECONDS.
  assert.equal(layerDuration(layer({ id: 2, duration: null, length: 12 })), 12)
}

// ── The fade envelope, which both backends must agree on ──────────────────
{
  const bed = layer({ id: 1, start: 10, duration: 180, length: 40, fade: 2, gain: 0.2 })
  assert.equal(gainAt(bed, 9.9), 0, 'silent before it starts')
  assert.equal(gainAt(bed, 10), 0, 'the fade begins at zero')
  assert.ok(Math.abs(gainAt(bed, 11) - 0.1) < 1e-9, 'half way through a 2s fade-in')
  assert.equal(gainAt(bed, 12), 0.2, 'full level once the fade is done')
  assert.equal(gainAt(bed, 30), 0.2)
  assert.ok(Math.abs(gainAt(bed, 49) - 0.1) < 1e-9, 'half way through the fade-out')
  assert.equal(gainAt(bed, 50), 0, 'silent after the crop')

  // A fade can never exceed half the cue, or in and out would overlap and the
  // bed would never reach its level.
  const stub = layer({ id: 2, start: 0, duration: 10, length: 3, fade: 9, gain: 1 })
  assert.equal(gainAt(stub, 1.5), 1, 'the midpoint of a short cue still hits full level')

  assert.equal(gainAt(layer({ id: 3, start: 0, duration: 4, fade: 0, gain: 0.5 }), 0), 0.5, 'no fade, no ramp')
}

// A cropped, faded cue in the graph: crop and fade run on the source timeline,
// BEFORE adelay moves it into chapter time. Swapping that order would fade the
// silence adelay inserts and leave the music itself untouched.
{
  const graph = mixFilterGraph([layer({ id: 1, start: 10, duration: 180, length: 40, fade: 2, gain: 0.2 })])!
  assert.equal(
    graph,
    '[1:a]atrim=0:40,afade=t=in:st=0:d=2,afade=t=out:st=38:d=2,adelay=10000:all=1,volume=0.2[l0];' +
      '[0:a][l0]amix=inputs=2:normalize=0:dropout_transition=0[aout]',
  )
}

// An ordinary SFX — no crop, no fade — must produce exactly the graph it did
// before beds existed, or every placed sound changes when nothing asked it to.
{
  const graph = mixFilterGraph([layer({ id: 1, start: 1.5 })])!
  assert.equal(graph.includes('atrim'), false)
  assert.equal(graph.includes('afade'), false)
}

// Float noise is not a filter argument: `atrim=0:37.99999999999999` is how a
// whole chapter render dies at the last step.
{
  const graph = mixFilterGraph([layer({ id: 1, start: 0, duration: 100, length: 0.1 + 0.2, fade: 0 })])!
  assert.ok(graph.includes('atrim=0:0.3'), graph)
}

// ── In-point: a cue that starts past its file's lead-in ───────────────────
{
  // Two seconds of silence at the head of the file, so the cue opens at 2.
  const bed = layer({ id: 1, start: 10, duration: 100, length: 30, offset: 2 })
  assert.equal(layersAt([bed], 10)[0].offset, 2, 'the cue opens on the music, not on the silence')
  assert.equal(layersAt([bed], 20)[0].offset, 12, 'and keeps running from there')
  assert.equal(layerDuration(bed), 30, 'the in-point does not change how long the cue occupies')

  const graph = mixFilterGraph([bed])!
  assert.ok(graph.includes('atrim=2:32'), graph)
  // atrim KEEPS the source's timestamps, so without this the cue would arrive
  // two seconds late on top of adelay's silence.
  assert.ok(graph.includes('asetpts=N/SR/TB'), 'the trimmed region has to be restamped to zero')
}

// ── Looping: a cue longer than its file ───────────────────────────────────
{
  // 40s of music under a 100s cue, starting 2s into the file.
  const bed = layer({ id: 1, start: 0, duration: 45, length: 100, offset: 2, loopSeconds: 40 })

  assert.equal(layerDuration(bed), 100, 'the cue is as long as the run it scores')
  assert.equal(sourceTimeAt(bed, 0), 2, 'starts at the in-point')
  assert.equal(sourceTimeAt(bed, 39), 41, 'plays through to the end of the region')
  assert.equal(sourceTimeAt(bed, 40), 2, 'and wraps back to the in-point, not to zero')
  assert.equal(sourceTimeAt(bed, 41), 3)
  assert.equal(sourceTimeAt(bed, 95), 2 + (95 % 40), 'still wrapping near the end of a long cue')
  assert.deepEqual(
    layersAt([bed], 90).map((a) => a.offset),
    [2 + (90 % 40)],
  )

  // The preview reads the wrap from layersAt; ffmpeg gets the same region as an
  // aloop. If these two ever disagree the monitor and the export play different
  // parts of the track.
  const graph = mixFilterGraph([bed])!
  assert.ok(graph.includes('atrim=2:42'), `loop region should be [2, 42]: ${graph}`)
  assert.ok(graph.includes('aloop=loop=-1:size=1920000'), `40s at 48kHz is 1920000 samples: ${graph}`)
  assert.ok(graph.includes('aformat=sample_rates=48000'), 'aloop counts samples, so the rate is pinned')
  assert.ok(graph.indexOf('aloop') < graph.indexOf('atrim=0:100'), 'the repetition is cut to the cue AFTER looping')
  assert.ok(graph.indexOf('atrim=0:100') < graph.indexOf('adelay'), 'and all of it before the cue is positioned')
}

// A layer with no in-point and no loop must produce EXACTLY the graph it did
// before either existed.
{
  const graph = mixFilterGraph([layer({ id: 1, start: 1.5 })])!
  assert.equal(graph.includes('atrim'), false)
  assert.equal(graph.includes('asetpts'), false)
  assert.equal(graph.includes('aloop'), false)
  assert.equal(sourceTimeAt(layer({ id: 1, start: 1.5 }), 2), 0.5, 'an unshifted sound reads straight through')
}

// ── Ducking and the gain step (shorts, plan 32 S5) ─────────────────────────
{
  const duck = { threshold: 0.05, ratio: 4, attackMs: 20, releaseMs: 350 }
  const one = layer({ id: 1, start: 1, gain: 0.5 })
  const plain = mixFilterGraph([one])
  assert.equal(mixFilterGraph([one], {}), plain, 'empty options are the plain graph')

  assert.equal(
    mixFilterGraph([one], { duck }),
    '[1:a]adelay=1000:all=1,volume=0.5[l0];' +
      '[0:a]aformat=sample_rates=44100:channel_layouts=stereo,asplit=2[voice][key];' +
      '[l0][key]sidechaincompress=threshold=0.05:ratio=4:attack=20:release=350[ducked];' +
      '[voice][ducked]amix=inputs=2:normalize=0:dropout_transition=0[aout]',
  )
  assert.equal(
    mixFilterGraph([one], { gainStep: { atSeconds: 12.5, db: 2.5 } }),
    '[1:a]adelay=1000:all=1,volume=0.5[l0];' +
      "[l0]volume='if(lt(t,12.5),1,1.3335)':eval=frame[stepped];" +
      '[0:a][stepped]amix=inputs=2:normalize=0:dropout_transition=0[aout]',
  )
  const both = mixFilterGraph([layer({ id: 1 }), layer({ id: 2 })], { duck, gainStep: { atSeconds: 3, db: 2.5 } })!
  assert.ok(both.includes('[l0][l1]amix=inputs=2:normalize=0:dropout_transition=0[bed];'), 'several layers are summed into one bed first')
  assert.ok(both.includes("[bed]volume='if(lt(t,3),1,1.3335)':eval=frame[stepped];"), 'the step is on the bed, before the duck')
  assert.ok(both.includes('[stepped][key]sidechaincompress='), 'the duck reads the stepped bed')
  assert.ok(both.endsWith('[voice][ducked]amix=inputs=2:normalize=0:dropout_transition=0[aout]'))
}

console.log('audioMix.check.ts: all assertions passed')
