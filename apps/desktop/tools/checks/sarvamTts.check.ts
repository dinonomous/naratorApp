import assert from 'assert'
import { encodeWavPCM16, decodeWavPCM16 } from '../../main/shared/media/wav'
import { splitForTts } from '../../main/features/tts/ttsText'
import { splitIntoSegments, joinSegments } from '../../main/features/narration/prompts/narration'

/**
 * The two pure halves of the Sarvam TTS path. Both are only exercised when
 * TTS_PROVIDER=sarvam, so neither gets caught by running the pipeline on a
 * Kokoro machine — and both fail QUIETLY if wrong: a bad WAV decode yields
 * noise at the right duration, a bad split drops narration off the end of a
 * panel. The HTTP call itself is not covered here (it needs a key and a
 * network); this is the logic that can be wrong without anyone noticing.
 */

// --- round trip: what the decoder must recover from the encoder -------------
{
  const original = Float32Array.from([0, 0.5, -0.5, 1, -1, 0.25])
  const { samples, sampleRate } = decodeWavPCM16(encodeWavPCM16(original, 24000))

  assert.strictEqual(sampleRate, 24000, 'sample rate must survive the round trip')
  assert.strictEqual(samples.length, original.length, 'sample count must survive the round trip')
  for (let i = 0; i < original.length; i++) {
    // PCM16 quantisation: one step is 1/32768.
    assert.ok(
      Math.abs(samples[i] - original[i]) < 1e-4,
      `sample ${i}: expected ~${original[i]}, got ${samples[i]}`,
    )
  }
}

// --- a chunk between fmt and data must not shift the payload ---------------
{
  // The 44-byte-header assumption would read the LIST chunk's bytes as audio.
  const plain = encodeWavPCM16(Float32Array.from([0.5, -0.5, 0.25]), 24000)
  const listChunk = Buffer.alloc(8 + 4)
  listChunk.write('LIST', 0, 'ascii')
  listChunk.writeUInt32LE(4, 4)
  listChunk.write('INFO', 8, 'ascii')

  const withList = Buffer.concat([plain.subarray(0, 36), listChunk, plain.subarray(36)])
  withList.writeUInt32LE(withList.length - 8, 4) // fix the RIFF size

  const { samples, sampleRate } = decodeWavPCM16(withList)
  assert.strictEqual(sampleRate, 24000, 'fmt must still be found past an interleaved chunk')
  assert.strictEqual(samples.length, 3, 'data chunk must be located by walking, not by offset 44')
  assert.ok(Math.abs(samples[0] - 0.5) < 1e-4, 'payload must not be shifted by the LIST chunk')
}

// --- a truncated transfer yields short audio, never an overread -------------
{
  const full = encodeWavPCM16(Float32Array.from([0.1, 0.2, 0.3, 0.4, 0.5]), 24000)
  const { samples } = decodeWavPCM16(full.subarray(0, full.length - 4)) // lose 2 samples
  assert.strictEqual(samples.length, 3, 'declared chunk size must not be trusted over the buffer')
}

// --- non-WAV input is rejected rather than silently decoded as noise --------
assert.throws(() => decodeWavPCM16(Buffer.from('not audio at all, really')), /RIFF/)

// --- splitting: under the limit is left alone ------------------------------
{
  assert.deepStrictEqual(splitForTts('', 2500), [], 'empty text produces no requests')
  assert.deepStrictEqual(splitForTts('   ', 2500), [], 'whitespace-only produces no requests')
  assert.deepStrictEqual(splitForTts('One short line.', 2500), ['One short line.'], 'short text is one chunk')
}

// --- splitting: prefers sentence ends, never exceeds the limit -------------
{
  const sentence = `${'a'.repeat(38)}. ` // 40 chars with the separator
  const text = sentence.repeat(10).trim() // ~399 chars
  const chunks = splitForTts(text, 100)

  assert.ok(chunks.length > 1, 'text over the limit must be split')
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 100, `chunk of ${chunk.length} exceeds the 100-char limit`)
  }
  assert.ok(
    chunks.every((c) => c.endsWith('.')),
    'splits should land on sentence ends when the text offers them',
  )
}

// --- splitting: no narration is lost, in either shape ----------------------
{
  const sentences = splitForTts(`${'word. '.repeat(200)}`.trim(), 100)
  assert.strictEqual(
    sentences.join(' ').replace(/\s+/g, ' '),
    `${'word. '.repeat(200)}`.trim().replace(/\s+/g, ' '),
    'sentence-split text must reassemble to the original',
  )

  // One sentence longer than the limit has no boundary to break on: it must be
  // hard-cut and kept, not dropped.
  const runOn = 'x'.repeat(250)
  const hardCut = splitForTts(runOn, 100)
  assert.strictEqual(hardCut.length, 3, 'an over-long sentence is cut into limit-sized pieces')
  assert.strictEqual(hardCut.join(''), runOn, 'a hard cut must lose no characters')
  for (const chunk of hardCut) {
    assert.ok(chunk.length <= 100, `hard-cut chunk of ${chunk.length} exceeds the limit`)
  }
}

// --- Hindi: the danda is a sentence end, or nothing splits ------------------
{
  // Real Hindi prose uses `।`, not `.`. Without it in the boundary class this
  // whole passage is one unsplittable chunk.
  const hindi = 'वह दरवाज़ा खोलता है। गार्ड पीछे हट जाता है। कमरा खाली है।'
  const chunks = splitForTts(hindi, 30)
  assert.ok(chunks.length > 1, 'Hindi text over the limit must split at the danda')
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 30, `Hindi chunk of ${chunk.length} exceeds the limit`)
  }
  assert.ok(
    chunks.every((c) => c.endsWith('।')),
    'Hindi splits should land on the danda, not mid-sentence',
  )
  assert.strictEqual(
    chunks.join(' ').replace(/\s+/g, ' '),
    hindi.replace(/\s+/g, ' '),
    'Hindi text must reassemble to the original',
  )
}

// --- Hindi: the narration segmenter must split too, or one panel takes all ---
{
  const hindi = 'वह दरवाज़ा खोलता है। गार्ड पीछे हट जाता है। कमरा खाली है।'
  const segments = splitIntoSegments(hindi)
  assert.strictEqual(segments.length, 3, 'each Hindi sentence must be its own segment')
  // The invariant the whole tag pass rests on: joining a range reproduces the
  // narrator's own words exactly.
  assert.strictEqual(joinSegments(segments, 1, 3), hindi, 'joining all Hindi segments must be lossless')
  assert.strictEqual(joinSegments(segments, 2, 2), 'गार्ड पीछे हट जाता है।', 'a single Hindi segment joins cleanly')
}

// --- English segmentation must be untouched by the danda addition -----------
{
  const english = 'He opens the door. The guard backs down, and the room is empty.'
  const segments = splitIntoSegments(english)
  assert.ok(segments.length >= 3, 'English still splits on punctuation and joining words')
  assert.strictEqual(joinSegments(segments, 1, segments.length), english, 'English join is still lossless')
}

console.log('sarvamTts.check.ts: OK')
