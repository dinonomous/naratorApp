import fsp from 'fs/promises'
import { runFfmpeg } from '~/shared/media/ffmpeg'
import { decodeWavPCM16 } from '~/shared/media/wav'
import { tmpFile } from '~/shared/storage'
import { SAMPLE_RATE, type Waveform } from './types'

/**
 * Any compressed speech an online engine returns (MP3 etc.) to the app's mono Waveform at SAMPLE_RATE, with the
 * line's speed applied here by ffmpeg (`atempo`: tempo without a pitch change).
 *
 * Why not trust the vendor: raw PCM carries no sample rate, and fish-audio's came back at a higher rate than
 * the one assumed, so every line played slow and deep (2.5x long, 2026-10-17). A compressed file states its
 * own rate and ffmpeg resamples it. Many speech models also ignore the `speed` field; tempo applied here makes
 * the overall speed and each emotion's speed behave the same on every online model.
 */
export async function decodeSpeech(bytes: ArrayBuffer, ext: string, speed: number, signal?: AbortSignal): Promise<Waveform> {
  const input = tmpFile(`.${ext}`)
  const output = tmpFile('.wav')
  try {
    await fsp.writeFile(input, Buffer.from(bytes))
    // One atempo stage takes 0.5-100; speed is already inside SPEED_RANGE.
    const tempo = Math.abs(speed - 1) < 0.005 ? [] : ['-filter:a', `atempo=${speed.toFixed(3)}`]
    await runFfmpeg(['-y', '-v', 'error', '-i', input, ...tempo, '-ac', '1', '-ar', String(SAMPLE_RATE), '-c:a', 'pcm_s16le', output], {
      signal,
      timeoutMs: 60_000,
    })
    return decodeWavPCM16(await fsp.readFile(output))
  } finally {
    await Promise.all([fsp.rm(input, { force: true }), fsp.rm(output, { force: true })])
  }
}
