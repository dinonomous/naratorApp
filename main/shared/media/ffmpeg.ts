import { spawn } from 'child_process'

/**
 * Ported from `_ffmpeg_executable()`. Python's primary lookup is a bundled
 * binary (`imageio_ffmpeg`), falling back to the system PATH. This app
 * doesn't bundle one (deferred, matching Phase 4's decision to rely on
 * system Chrome for puppeteer rather than a bundled download) — `FFMPEG_PATH`
 * lets a packaged build override this later without code changes.
 */
function resolveFfmpegPath(): string {
  return process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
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
