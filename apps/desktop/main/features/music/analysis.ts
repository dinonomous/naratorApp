import log from '~/core/logger'
import * as musicAnalysisRepo from '~/shared/db/repository/musicAnalysis'
import { probeDuration, runFfmpegCapture } from '~/shared/media/ffmpeg'
import { resolvePath } from '~/shared/storage'
import { MUSIC, MUSIC_ANALYZER_VERSION } from './music.config'
import { parseMusicAnalysis, type MusicMeasurements } from './measure'
import type { MusicAnalysis } from '~/shared/db/schema'

/**
 * Measuring a music file, once. All three filters are pass-through, so ONE pass
 * gets everything (0.5s for a 25s file): silencedetect for the lead-in and tail,
 * astats for density, loudnorm's json for loudness/range/true peak.
 *
 * Cached in `music_analysis` forever — an asset's bytes never change (a replaced
 * file is a new asset), so only a MUSIC_ANALYZER_VERSION bump re-measures.
 */
export async function analyzeAudioFile(filePath: string): Promise<MusicMeasurements> {
  const filters = [
    `silencedetect=noise=${MUSIC.silence.noiseDb}dB:d=${MUSIC.silence.minSeconds}`,
    'astats=measure_perchannel=none',
    'loudnorm=print_format=json',
  ].join(',')
  const [stderr, duration] = await Promise.all([
    runFfmpegCapture(['-hide_banner', '-nostats', '-i', filePath, '-af', filters, '-f', 'null', '-']),
    probeDuration(filePath),
  ])
  return parseMusicAnalysis(stderr, duration)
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
    const measured = await analyzeAudioFile(filePath)
    const row = musicAnalysisRepo.upsertMusicAnalysis({
      assetId,
      ...measured,
      analyzerVersion: MUSIC_ANALYZER_VERSION,
    })
    log.info(
      `[Music] Analysed ${assetId}: ${measured.loudnessLufs ?? '?'} LUFS, energy ${
        measured.energy?.toFixed(2) ?? '?'
      }, lead-in ${measured.leadInSeconds.toFixed(2)}s, tail ${measured.tailSeconds.toFixed(2)}s`,
    )
    return row
  } catch (err) {
    log.warn(`[Music] Analysis failed for ${assetId}: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}
