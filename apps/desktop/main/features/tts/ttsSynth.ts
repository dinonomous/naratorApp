import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { config } from '~/core/config'
import * as audioResultsRepo from '~/shared/db/repository/audioResults'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { applyChunkPacing } from '~/features/narration/pacing'
import { expandTitlesForSpeech, transformProsody } from './ttsText'
import { getKokoroPool } from '~/ml/workerPool'
import { sarvamSynthesize } from './sarvamTts'
import { cleanNarrationText } from '~/features/narration/prompts/common'
import { tmpFile } from '~/shared/storage'
import { storageDirs } from '~/shared/storage/paths'
import { encodeWavPCM16 } from '~/shared/media/wav'

/**
 * Shared by the
 * full-chapter `ttsStage` (main/features/tts/tts.ts) and the single-panel
 * `refreshPanelNarration` (main/pipeline/narrationRefresh.ts).
 *
 * Panel wavs are scratch, not library assets: the chapter video is the thing
 * worth keeping, and it already contains this audio. So the file lands in
 * `storage/tmp` (wiped on startup) under a name derived from the panel id,
 * and `ensurePanelAudio()` re-synthesizes it whenever it's gone. Nothing
 * accumulates, and the old "leaked orphaned.wav" failure mode can't exist
 * because there's no stored file to leak.
 */

export interface TtsChunkInput {
  panelId: number
  narrationResultId: number
  narration: string
  emotion: string
  intensity: number
  voiceSpeed: number
  voiceTension: number
  voicePause: number
}

interface KokoroSynthOutput {
  samples: number[]
  sampleRate: number
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('cancelled')
}

export async function synthesizeWaveform(
  text: string,
  speed: number,
  tension: number,
  signal?: AbortSignal,
): Promise<{ samples: Float32Array; sampleRate: number }> {
  const transformed = transformProsody(expandTitlesForSpeech(cleanNarrationText(text)))
  if (!transformed.trim()) {
    // Empty text: a near-silent 1-sample
    // clip, matching `sf.write(output_path, np.zeros(1), 24000)`.
    return { samples: new Float32Array(1), sampleRate: 24000 }
  }
  checkCancelled(signal)

  // Bulbul has no voice blending, so `tension` is Kokoro-only and is dropped
  // here rather than faked — only pace survives the swap. Pacing still shapes
  // speed and the inter-panel pause on both paths.
  if (config.ttsProvider === 'sarvam') return sarvamSynthesize(transformed, speed, signal)

  const result = (await getKokoroPool().run({
    text: transformed,
    baseVoice: config.ttsVoiceBase,
    tensionVoice: config.ttsVoiceTension,
    voiceTension: tension,
    blendPower: config.ttsVoiceBlendPower,
    speed,
  })) as KokoroSynthOutput
  return { samples: Float32Array.from(result.samples), sampleRate: result.sampleRate }
}

/** What `audio_results.voice` records — which backend and voice made this wav. */
function voiceLabel(): string {
  return config.ttsProvider === 'sarvam'
    ? `${config.sarvamTtsModel}/${config.sarvamTtsSpeaker}`
    : `${config.ttsVoiceBase}+${config.ttsVoiceTension}`
}

/** Scratch path of a panel's synthesized wav — derived from the id, so no column stores it. */
export function panelAudioPath(panelId: number): string {
  return path.join(storageDirs().tmp, `panel-${panelId}.wav`)
}

/**
 * The wav path for a panel, synthesizing it first if the scratch file isn't
 * there (a restart clears tmp). Everything needed to reproduce it lives in
 * `narration_results`, so this is always recoverable — that's what makes not
 * storing the audio safe. Returns null when the panel has no narration yet.
 *
 * Concurrent callers for one panel share a single synthesis: an <audio> element
 * fires several range requests while the first is still synthesizing, and each
 * would otherwise pay for its own Sarvam call.
 */
const inFlightAudio = new Map<number, Promise<string | null>>()

export function ensurePanelAudio(panelId: number, signal?: AbortSignal): Promise<string | null> {
  const wavPath = panelAudioPath(panelId)
  if (fs.existsSync(wavPath)) return Promise.resolve(wavPath)

  let pending = inFlightAudio.get(panelId)
  if (!pending) {
    pending = synthesizeMissingPanelAudio(panelId, wavPath, signal).finally(() => inFlightAudio.delete(panelId))
    inFlightAudio.set(panelId, pending)
  }
  return pending
}

async function synthesizeMissingPanelAudio(
  panelId: number,
  wavPath: string,
  signal?: AbortSignal,
): Promise<string | null> {

  const nr = narrationResultsRepo.getLatestNarrationResult(panelId)
  if (!nr) return null
  await synthesizePanelAudio(
    {
      panelId,
      narrationResultId: nr.id,
      narration: nr.text,
      emotion: nr.emotion,
      intensity: nr.intensity,
      voiceSpeed: nr.voiceSpeed ?? 1.0,
      voiceTension: nr.voiceTension ?? config.ttsVoiceDefaultTension,
      voicePause: nr.voicePause ?? 0,
    },
    signal,
  )
  return fs.existsSync(wavPath) ? wavPath : null
}

/** Synthesizes one panel's WAV into scratch and records its `audio_results` row. */
export async function synthesizePanelAudio(input: TtsChunkInput, signal?: AbortSignal): Promise<void> {
  let narration = input.narration || ''
  let pause = input.voicePause

  if (!narration.trim()) {
    const pacing = applyChunkPacing(input.emotion, input.intensity, '')
    pause = Math.max(pause, pacing.voicePause)
    narration = ''
  }

  const { samples, sampleRate } = await synthesizeWaveform(
    narration,
    input.voiceSpeed,
    input.voiceTension,
    signal,
  )
  // Write-then-rename: ffmpeg (or the media server) must never open a wav
  // that's still being written.
  const tmpPath = tmpFile('.wav')
  await fsp.writeFile(tmpPath, encodeWavPCM16(samples, sampleRate))
  await fsp.rename(tmpPath, panelAudioPath(input.panelId))

  // One row per panel — insertAudioResult replaces, so no delete needed here.
  audioResultsRepo.insertAudioResult({
    panelId: input.panelId,
    narrationResultId: input.narrationResultId,
    voice: voiceLabel(),
    speed: input.voiceSpeed,
    appliedPause: pause,
    durationSeconds: samples.length / sampleRate,
  })
}

/**
 * One-off synthesis for text that isn't a panel's narration_results row (the
 * end-credits outro line — see main/features/video/outro.ts). Same pacing/waveform path
 * as a panel, minus everything that exists to make a wav re-derivable from a
 * DB row: there's no narration_results id to key off, so the caller owns the
 * returned path and is responsible for deleting it once it's been composited
 * into a video.
 */
export async function synthesizeAdHocAudio(
  text: string,
  emotion: string,
  intensity: number,
  signal?: AbortSignal,
): Promise<{ path: string; durationSeconds: number }> {
  const pacing = applyChunkPacing(emotion, intensity, text)
  const { samples, sampleRate } = await synthesizeWaveform(text, pacing.voiceSpeed, pacing.voiceTension, signal)
  const wavPath = tmpFile('.wav')
  await fsp.writeFile(wavPath, encodeWavPCM16(samples, sampleRate))
  return { path: wavPath, durationSeconds: samples.length / sampleRate }
}

/**
 * Returns rather than throws once retries are exhausted, so one bad panel
 * doesn't abort the whole stage.
 *
 * Backs off between attempts. This loop used to retry instantly, on the
 * reasoning that local ONNX inference is never rate-limited — true of Kokoro,
 * false the moment TTS_PROVIDER=sarvam makes this a metered HTTP call, where
 * three instant retries just spend the same 429 three times. Costs a local
 * failure a couple of seconds it was never going to need anyway.
 */
export async function synthesizePanelAudioWithRetry(input: TtsChunkInput, signal?: AbortSignal): Promise<void> {
  for (let attempt = 1; attempt <= config.pipelineMaxRetries; attempt++) {
    checkCancelled(signal)
    try {
      await synthesizePanelAudio(input, signal)
      return
    } catch (err) {
      if (err instanceof Error && err.message === 'cancelled') throw err
      if (attempt === config.pipelineMaxRetries) {
        console.warn(`[tts] Failed TTS for panel ${input.panelId} after ${attempt} attempts:`, err)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000))
    }
  }
}
