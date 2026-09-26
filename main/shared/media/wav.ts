/**
 * Minimal dependency-free PCM16 mono WAV encoder — Kokoro's raw output is a
 * float32 waveform (), and this is the
 * only place that needs turning it into a file on disk, so a 44-byte header
 * writer is simpler than adding an npm `wav`/`node-wav` dependency for it.
 */
export function encodeWavPCM16(samples: Float32Array, sampleRate: number): Buffer {
  const numSamples = samples.length
  const bytesPerSample = 2
  const dataSize = numSamples * bytesPerSample
  const buffer = Buffer.alloc(44 + dataSize)

  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16) // fmt chunk size
  buffer.writeUInt16LE(1, 20) // PCM
  buffer.writeUInt16LE(1, 22) // mono
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * bytesPerSample, 28) // byte rate
  buffer.writeUInt16LE(bytesPerSample, 32) // block align
  buffer.writeUInt16LE(16, 34) // bits per sample
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(dataSize, 40)

  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    buffer.writeInt16LE(Math.round(s * 32767), 44 + i * bytesPerSample)
  }

  return buffer
}

/**
 * The mirror of the above: PCM16 WAV bytes -> float samples. Needed since TTS
 * gained a remote backend — Kokoro hands back a raw float waveform, Sarvam's
 * Bulbul hands back an encoded WAV, and everything downstream wants samples.
 *
 * Walks the RIFF chunk list rather than assuming the 44-byte header written
 * above: this parses someone else's encoder's output, which may carry a
 * LIST/fact chunk ahead of `data`.
 */
export function decodeWavPCM16(buf: Buffer): { samples: Float32Array; sampleRate: number } {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE payload')
  }

  let sampleRate = 0
  for (let offset = 12; offset + 8 <= buf.length; ) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    const body = offset + 8

    if (id === 'fmt ' && body + 8 <= buf.length) sampleRate = buf.readUInt32LE(body + 4)
    if (id === 'data') {
      if (!sampleRate) throw new Error('WAV data chunk came before its fmt chunk')
      // Trust the buffer's real length over the declared chunk size, so a
      // truncated transfer yields short audio instead of reading past the end.
      const end = Math.min(body + size, buf.length)
      const count = Math.max(0, (end - body) >> 1)
      const samples = new Float32Array(count)
      for (let i = 0; i < count; i++) samples[i] = buf.readInt16LE(body + i * 2) / 32768
      return { samples, sampleRate }
    }
    offset = body + size + (size & 1) // RIFF chunks are word-aligned
  }
  throw new Error('WAV had no data chunk')
}
