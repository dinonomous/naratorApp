import { spawn } from 'child_process'

/**
 * System ffmpeg, same call as relying on system Chrome for puppeteer. No
 * bundled binary; `FFMPEG_PATH` lets a packaged build override without code.
 */
function resolveFfmpegPath(): string {
  return process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
}

function resolveFfprobePath(): string {
  return process.env.FFPROBE_PATH?.trim() || 'ffprobe'
}

export interface StreamInfo {
  /** Video codec/geometry. Must match across inputs to stream-copy video. */
  video: string
  /** Audio codec/rate/layout. Must match for the demuxer to parse packets correctly. */
  audio: string
  sampleRate: string
  channels: string
}

/**
 * Video and audio stream parameters, split so they can be judged separately.
 *
 * The split is the point: the demuxer applies the FIRST input's parameters to
 * every packet, so a mismatch makes it decode later files with the wrong config
 * ("Number of bands exceeds limit", an invented channel count). But a mismatch
 * in AUDIO alone is cheap to repair without touching the video, and that is by
 * far the common case here — chapters share one render pipeline, so geometry
 * matches while audio follows whatever the source used.
 */
export function probeStreams(filePath: string): Promise<StreamInfo | null> {
  return new Promise((resolve) => {
    const proc = spawn(resolveFfprobePath(), [
      '-v', 'error',
      '-show_entries', 'stream=codec_type,codec_name,width,height,sample_rate,channels',
      '-of', 'json',
      filePath,
    ])
    let stdout = ''
    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    proc.on('error', () => resolve(null))
    proc.on('close', (code) => {
      if (code !== 0) return resolve(null)
      try {
        const streams = (JSON.parse(stdout).streams ?? []) as Array<Record<string, unknown>>
        const video = streams.find((s) => s.codec_type === 'video')
        const audio = streams.find((s) => s.codec_type === 'audio')
        if (!video || !audio) return resolve(null)
        resolve({
          video: `${video.codec_name},${video.width},${video.height}`,
          audio: `${audio.codec_name},${audio.sample_rate},${audio.channels}`,
          sampleRate: String(audio.sample_rate),
          channels: String(audio.channels),
        })
      } catch {
        resolve(null)
      }
    })
  })
}

/** Duration in seconds, or null when ffprobe can't read the file. */
export function probeDuration(filePath: string): Promise<number | null> {
  return new Promise((resolve) => {
    const proc = spawn(resolveFfprobePath(), [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      filePath,
    ])
    let stdout = ''
    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    proc.on('error', () => resolve(null))
    proc.on('close', (code) => {
      const seconds = Number.parseFloat(stdout.trim())
      resolve(code === 0 && Number.isFinite(seconds) ? seconds : null)
    })
  })
}

/**
 * Global flags for an ffmpeg invocation that runs alongside `parallelRenders`
 * others. Must be placed before the first `-i`.
 *
 * Each ffmpeg otherwise sizes its filter and codec thread pools to the whole
 * machine, so N of them oversubscribe it N-fold. Measured over 16 panel clips:
 * ffmpeg defaults 17.76s, `-threads 1` alone 17.47s, `-filter_threads 1` alone
 * 15.81s, both 15.31s. The filter flags are the ones that matter — the encode
 * is nearly free here (see the hardware-encoding note in videoRender.ts).
 *
 * Only for the concurrent path. A lone re-encode (the recap-rebuild fallback)
 * should keep every core it can get.
 */
export const CONCURRENT_FFMPEG_FLAGS = [
  '-threads', '1',
  '-filter_threads', '1',
  '-filter_complex_threads', '1',
]

/**
 * Runs ffmpeg and resolves with its STDERR, where the analysis filters report.
 * `runFfmpeg` throws stderr away on success; here it IS the result.
 */
export function runFfmpegCapture(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(resolveFfmpegPath(), args)
    let stderr = ''
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    proc.on('error', (err) => {
      reject(new Error(`ffmpeg not found or failed to start: ${err.message}`))
    })
    proc.on('close', (code) => {
      if (code === 0) resolve(stderr)
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-4000)}`))
    })
  })
}

/** Runs ffmpeg with the given args; resolves on exit 0, rejects with captured stderr otherwise. */
export function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(resolveFfmpegPath(), args)
    let stderr = ''
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    proc.on('error', (err) => {
      reject(new Error(`ffmpeg not found or failed to start: ${err.message}`))
    })
    proc.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-4000)}`))
    })
  })
}
