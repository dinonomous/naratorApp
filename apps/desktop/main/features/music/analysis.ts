import { MEASURE_FILTER } from '~/shared/media/loudness'
import fsp from 'fs/promises'
import log from '~/core/logger'
import * as musicAnalysisRepo from '~/shared/db/repository/musicAnalysis'
import { probeDuration, runFfmpeg, runFfmpegCapture } from '~/shared/media/ffmpeg'
import { resolvePath, tmpFile } from '~/shared/storage'
import { MUSIC, MUSIC_ANALYZER_VERSION } from './music.config'
import { parseMusicAnalysis, type MusicMeasurements } from './measure'
import { analyzeBeats, type BeatAnalysis } from './beats'
import type { MusicAnalysis } from '~/shared/db/schema'

/**
 * Measuring a music file, once. All three filters are pass-through, so ONE pass
 * gets everything (0.5s for a 25s file): silencedetect for the lead-in and tail,
 * astats for density, loudnorm's json for loudness/range/true peak.
 *
 * Cached in `music_analysis` forever — an asset's bytes never change (a replaced
 * file is a new asset), so only a MUSIC_ANALYZER_VERSION bump re-measures.
 */
async function analyzeAudioFile(filePath: string): Promise<MusicMeasurements> {
  const filters = [
    `silencedetect=noise=${MUSIC.silence.noiseDb}dB:d=${MUSIC.silence.minSeconds}`,
    'astats=measure_perchannel=none',
    MEASURE_FILTER,
  ].join(',')
  const [stderr, duration] = await Promise.all([
    runFfmpegCapture(['-hide_banner', '-nostats', '-i', filePath, '-af', filters, '-f', 'null', '-']),
    probeDuration(filePath),
  ])
  return parseMusicAnalysis(stderr, duration)
}

/**
 * The bass decoded to mono f32 (a scratch file: ffmpeg's runner reads stdout as text) and handed to beats.ts.
 * A second decode, not a fourth filter on the pass above: that one never produces samples, it only reports.
 */
async function analyzeBass(filePath: string): Promise<BeatAnalysis> {
  const { sampleRate, lowpassHz } = MUSIC.beats
  const raw = tmpFile('.f32')
  try {
    // Two poles: one 12 dB/oct low-pass still lets the snare's body through.
    await runFfmpeg([
      '-y',
      '-hide_banner',
      '-v',
      'error',
      '-i',
      filePath,
      '-vn',
      '-ac',
      '1',
      '-af',
      `lowpass=f=${lowpassHz},lowpass=f=${lowpassHz}`,
      '-ar',
      String(sampleRate),
      '-f',
      'f32le',
      raw,
    ])
    const bytes = await fsp.readFile(raw)
    return analyzeBeats(new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4), sampleRate)
  } finally {
    await fsp.rm(raw, { force: true })
  }
}

/**
 * Measures the track unless a current analysis exists. Returns null rather than
 * throwing: an unmeasured track still scores at the fallback gain, and losing
 * music is not a reason to fail a chapter.
 */
export async function ensureAnalysis(assetId: string): Promise<MusicAnalysis | null> {
  const existing = musicAnalysisRepo.getMusicAnalysis(assetId)
  if (existing && existing.analyzerVersion >= MUSIC_ANALYZER_VERSION) return existing

  const filePath = resolvePath(assetId)
  if (!filePath) {
    log.warn(`[Music] Cannot analyse ${assetId}: the file is missing`)
    return null
  }

  try {
    const [measured, beats] = await Promise.all([analyzeAudioFile(filePath), analyzeBass(filePath)])
    const row = musicAnalysisRepo.upsertMusicAnalysis({
      assetId,
      ...measured,
      bpm: beats.bpm,
      beats: JSON.stringify(beats.beats),
      drops: JSON.stringify(beats.drops),
      analyzerVersion: MUSIC_ANALYZER_VERSION,
    })
    log.info(
      `[Music] Analysed ${assetId}: ${measured.loudnessLufs ?? '?'} LUFS, energy ${
        measured.energy?.toFixed(2) ?? '?'
      }, lead-in ${measured.leadInSeconds.toFixed(2)}s, tail ${measured.tailSeconds.toFixed(2)}s, ${beats.bpm ?? '?'} BPM, ${
        beats.drops.length
      } drop(s) at ${beats.drops.map((d) => d.at).join(' / ') || '-'}`,
    )
    return row
  } catch (err) {
    log.warn(`[Music] Analysis failed for ${assetId}: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}
