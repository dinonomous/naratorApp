import { spawn, type ChildProcess } from 'child_process'
import os from 'os'
import path from 'path'
import { CancelledError } from '../cancel'
import { performanceProfile } from '../settings/performance'
import { createWorkLimiter } from '../workLimiter'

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

export interface RunOptions {
  /** Abort kills the child (SIGKILL) and rejects with the signal's reason, a CancelledError for Stop. */
  signal?: AbortSignal
  /** Kills a hung child. Not a CancelledError: a timeout is a failure, not a Stop. */
  timeoutMs?: number
}

// ponytail: one flat cap per call — a render legitimately running longer than this needs a per-call value.
const FFMPEG_TIMEOUT_MS = 60 * 60_000
const FFPROBE_TIMEOUT_MS = 30_000

const live = new Set<ChildProcess>()

/** Quit path: no ffmpeg may outlive the app and keep writing into storage/tmp. */
export function killAllFfmpeg(): void {
  for (const proc of live) proc.kill('SIGKILL')
}

/** A probe that can't run (ffprobe missing, timed out) reads as "no info", but loudly and never as a swallowed Stop. */
async function probeExec(args: string[], signal?: AbortSignal): Promise<Finished | null> {
  try {
    return await exec(resolveFfprobePath(), args, { signal }, FFPROBE_TIMEOUT_MS)
  } catch (err) {
    if (signal?.aborted) throw err
    console.warn(`[ffmpeg] ffprobe failed: ${(err as Error).message}`)
    return null
  }
}

interface Finished {
  code: number | null
  stdout: string
  stderr: string
}

let priorityWarned = false

/**
 * Starts the child at the performance mode's OS priority (Settings → Performance). A low-priority ffmpeg
 * still gets every idle core, so it only gives way when the user's own apps want the CPU. Best effort:
 * a priority the OS refuses (raising one back above the app's own needs privileges) leaves it as is.
 */
function lowerPriority(proc: ChildProcess): void {
  const priority = performanceProfile().ffmpegPriority
  if (!proc.pid || priority === os.constants.priority.PRIORITY_NORMAL) return
  try {
    os.setPriority(proc.pid, priority)
  } catch (err) {
    if (!priorityWarned) console.warn(`[ffmpeg] could not lower process priority: ${(err as Error).message}`)
    priorityWarned = true
  }
}

const withFfmpegSlot = createWorkLimiter(() => performanceProfile().ffmpegSlots)

/** Spawns, tracks and collects one child. Rejects on spawn failure, abort or timeout; resolves on any exit. */
function exec(bin: string, args: string[], { signal, timeoutMs }: RunOptions, limitMs: number): Promise<Finished> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new CancelledError())
    const proc = spawn(bin, args)
    live.add(proc)
    lowerPriority(proc)
    const started = Date.now()
    // The output file (last arg) is what identifies the job; the filter graphs would drown the log.
    const what = `${path.basename(bin)} ${args.length} args -> ${path.basename(args[args.length - 1] ?? '')}`
    let stdout = ''
    let stderr = ''
    let failure: unknown
    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    const onAbort = () => {
      failure ??= signal!.reason ?? new CancelledError()
      proc.kill('SIGKILL')
      console.info(`[ffmpeg] killed on cancel after ${Date.now() - started}ms: ${what}`)
    }
    const timer = setTimeout(() => {
      failure ??= new Error(`${bin} timed out after ${Math.round((timeoutMs ?? limitMs) / 1000)}s`)
      proc.kill('SIGKILL')
      console.error(`[ffmpeg] TIMED OUT after ${Date.now() - started}ms: ${what}`)
    }, timeoutMs ?? limitMs)
    let done = false
    function finish(settle: () => void) {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      live.delete(proc)
      settle()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    proc.on('error', (err) => {
      console.error(`[ffmpeg] could not start ${bin}: ${err.message}`)
      finish(() => reject(new Error(`${bin} not found or failed to start: ${err.message}`)))
    })
    proc.on('close', (code, sig) => {
      // A kill is already logged above; everything else gets one line, with the tail of stderr on failure.
      if (!done && failure === undefined) {
        const tail = code === 0 ? '' : ` | ${stderr.trim().split('\n').slice(-3).join(' / ')}`
        console.info(`[ffmpeg] exit=${code ?? sig} ${Date.now() - started}ms: ${what}${tail}`)
      }
      // Keep admission and scratch-file ownership until the killed child has actually closed.
      finish(() => (failure !== undefined ? reject(failure) : resolve({ code, stdout, stderr })))
    })
  })
}

export interface StreamInfo {
  /** Video codec/geometry. Must match across inputs to stream-copy video. */
  video: string
  /** Audio codec/rate/layout. Must match for the demuxer to parse packets correctly. */
  audio: string
  sampleRate: string
  channels: string
}

/** The opening arguments every render shares: overwrite the output, say nothing but errors. */
export const FFMPEG_QUIET = ['-y', '-hide_banner', '-v', 'error'] as const
/** Delivery audio. */
export const AAC_192K = ['-c:a', 'aac', '-b:a', '192k'] as const
/** Moves the index to the front so a file starts playing before it is fully loaded. */
export const FASTSTART = ['-movflags', '+faststart'] as const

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
export async function probeStreams(filePath: string, signal?: AbortSignal): Promise<StreamInfo | null> {
  const args = ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,sample_rate,channels', '-of', 'json', filePath]
  const res = await probeExec(args, signal)
  if (!res || res.code !== 0) return null
  const { stdout } = res
  try {
    const streams = (JSON.parse(stdout).streams ?? []) as Array<Record<string, unknown>>
    const video = streams.find((s) => s.codec_type === 'video')
    const audio = streams.find((s) => s.codec_type === 'audio')
    if (!video || !audio) return null
    return {
      video: `${video.codec_name},${video.width},${video.height}`,
      audio: `${audio.codec_name},${audio.sample_rate},${audio.channels}`,
      sampleRate: String(audio.sample_rate),
      channels: String(audio.channels),
    }
  } catch (err) {
    console.warn(`[ffmpeg] probeStreams: unreadable ffprobe output for ${filePath}:`, err)
    return null
  }
}

/** Duration in seconds, or null when ffprobe can't read the file. */
export async function probeDuration(filePath: string, signal?: AbortSignal): Promise<number | null> {
  const args = ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath]
  const res = await probeExec(args, signal)
  const seconds = Number.parseFloat(res?.stdout.trim() ?? '')
  return res?.code === 0 && Number.isFinite(seconds) ? seconds : null
}

/** Filter flags are global; codec threads must be scoped to the output separately. */
export const CONCURRENT_FFMPEG_FLAGS = ['-filter_threads', '1', '-filter_complex_threads', '1']
export const CONCURRENT_FFMPEG_OUTPUT_FLAGS = ['-threads:v', '1']

/**
 * Runs ffmpeg and resolves with its STDERR, where the analysis filters report.
 * `runFfmpeg` throws stderr away on success; here it IS the result.
 */
export async function runFfmpegCapture(args: string[], opts: RunOptions = {}): Promise<string> {
  return withFfmpegSlot(async () => {
    const { code, stderr } = await exec(resolveFfmpegPath(), args, opts, FFMPEG_TIMEOUT_MS)
    if (code !== 0) throw new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-4000)}`)
    return stderr
  }, opts.signal)
}

/** Runs ffmpeg with the given args; resolves on exit 0, rejects with captured stderr otherwise. */
export async function runFfmpeg(args: string[], opts: RunOptions = {}): Promise<void> {
  await runFfmpegCapture(args, opts)
}
