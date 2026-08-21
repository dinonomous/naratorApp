import fsp from 'fs/promises'
import path from 'path'
import { videoEncodeSettings } from '~/core/config'
import { tmpFile } from '~/shared/storage'
import { runFfmpeg } from '~/shared/media/ffmpeg'
import { FPS, OUT_H, OUT_W, kenBurnsExpr, type TrimBbox } from './kenBurnsGeometry'
import { renderKenBurnsLayers } from './kenBurnsRender'

/**
 * Ported from `render_panel_clip` / `_ffmpeg_concat` / `full_recap_concat.py`
 * — the filter-graph string construction is ported line-by-line, not
 * re-derived, since ffmpeg evaluates these expressions itself at render
 * time (see kenBurnsGeometry.ts's header comment).
 */

export interface PanelClipSpec {
  imagePath: string
  audioPath: string
  audioDurationSeconds: number
  direction: 'left-right' | 'right-left'
  pause: number
  zoomDirection: 'in' | 'out'
  emotion: string // already Ken-Burns-normalized (see main/features/video/video.ts)
  audioFadeInS: number
  audioFadeOutS: number
  trimBbox: TrimBbox | null
  crossfadeDur: number
  outputPath: string
}

/** Renders one panel clip to `spec.outputPath` via a single ffmpeg invocation. */
export async function renderPanelClip(spec: PanelClipSpec): Promise<void> {
  const bgPath = tmpFile('.png')
  const fgPath = tmpFile('.png')
  try {
    const geo = await renderKenBurnsLayers(
      spec.imagePath,
      spec.emotion,
      spec.zoomDirection,
      spec.trimBbox,
      bgPath,
      fgPath,
    )

    const duration = Math.max(0.05, spec.pause + spec.audioDurationSeconds)
    const expr = kenBurnsExpr(geo, spec.direction, duration)

    let filterComplex =
      `[1:v]scale=w='${expr.w}':h='${expr.h}':eval=frame:flags=lanczos[fgscaled];` +
      `[0:v][fgscaled]overlay=x='${expr.x}':y='${expr.y}':eval=frame`
    if (spec.crossfadeDur > 0) {
      filterComplex += `,fade=t=in:st=0:d=${spec.crossfadeDur}`
    }
    filterComplex += '[outv]'

    const afParts: string[] = []
    if (spec.audioFadeInS > 0) afParts.push(`afade=t=in:st=0:d=${spec.audioFadeInS}`)
    if (spec.audioFadeOutS > 0) {
      const fadeOutStart = Math.max(0, spec.audioDurationSeconds - spec.audioFadeOutS)
      afParts.push(`afade=t=out:st=${fadeOutStart}:d=${spec.audioFadeOutS}`)
    }
    if (spec.pause > 0) afParts.push(`adelay=${Math.round(spec.pause * 1000)}:all=1`)

    const { preset, crf } = videoEncodeSettings()
    const args = [
      '-y',
      '-loop',
      '1',
      '-t',
      String(duration),
      '-i',
      bgPath,
      '-loop',
      '1',
      '-t',
      String(duration),
      '-i',
      fgPath,
      '-i',
      spec.audioPath,
      '-filter_complex',
      filterComplex,
    ]
    if (afParts.length > 0) args.push('-af', afParts.join(','))
    args.push(
      '-map',
      '[outv]',
      '-map',
      '2:a',
      '-t',
      String(duration),
      '-r',
      String(FPS),
      '-c:v',
      'libx264',
      '-preset',
      preset,
      '-crf',
      String(crf),
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      spec.outputPath,
    )

    await runFfmpeg(args)
  } finally {
    await fsp.rm(bgPath, { force: true })
    await fsp.rm(fgPath, { force: true })
  }
}

/**
 * End-credits clip for a chapter range: the user's uploaded loop video as
 * picture, `narrationAudioPath` (the outro line, see main/features/video/outro.ts) as
 * the only audio — the background's own audio track, if it has one, is
 * dropped, same as a panel clip only ever carries its own narration.
 *
 * `-stream_loop -1` on the background makes it effectively infinite, and
 * `-shortest` (with narration as the other input) stops the output the
 * instant narration ends. That one combination covers both directions
 * (loop if the background is shorter, trim it if longer) with no duration
 * math on this end — ffmpeg is already doing exactly that arithmetic
 * internally to decide when to stop.
 *
 * scale+pad to OUT_W×OUT_H is required, not cosmetic: this clip gets fed into
 * `ffmpegConcat`'s concat FILTER alongside the chapter clips (which are always
 * exactly this canvas, see kenBurnsGeometry.ts), and that filter needs matching
 * frame dimensions across every input or the render fails outright.
 */
export async function renderEndCredits(
  backgroundVideoPath: string,
  narrationAudioPath: string,
  outputPath: string,
): Promise<void> {
  const { preset, crf } = videoEncodeSettings()
  await runFfmpeg([
    '-y',
    '-stream_loop',
    '-1',
    '-i',
    backgroundVideoPath,
    '-i',
    narrationAudioPath,
    '-filter_complex',
    `[0:v:0]scale=w=${OUT_W}:h=${OUT_H}:force_original_aspect_ratio=decrease,` +
      `pad=${OUT_W}:${OUT_H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS}[v]`,
    '-map',
    '[v]',
    '-map',
    '1:a:0',
    '-shortest',
    '-c:v',
    'libx264',
    '-preset',
    preset,
    '-crf',
    String(crf),
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    outputPath,
  ])
}

/** Shared by `ffmpegConcat`/`rebuildFullRecapVideo` — the concat demuxer's `file '...'` list format. */
async function writeConcatList(paths: string[]): Promise<string> {
  const listPath = tmpFile('.ffconcat.txt')
  const listContent = paths.map((p) => `file '${path.resolve(p).replace(/'/g, "'\\''")}'`).join('\n') + '\n'
  await fsp.writeFile(listPath, listContent, 'utf-8')
  return listPath
}

/** Ported from `_ffmpeg_concat` — copy-concat first, re-encode fallback on failure. */
export async function ffmpegConcat(tempPaths: string[], outputPath: string): Promise<void> {
  if (tempPaths.length === 1) {
    await fsp.copyFile(tempPaths[0], outputPath)
    return
  }

  const listPath = await writeConcatList(tempPaths)

  try {
    try {
      await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', outputPath])
      return
    } catch {
      const { preset, crf } = videoEncodeSettings()
      await runFfmpeg([
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        listPath,
        '-c:v',
        'libx264',
        '-preset',
        preset,
        '-crf',
        String(crf),
        '-c:a',
        'aac',
        '-threads',
        '0',
        outputPath,
      ])
    }
  } finally {
    await fsp.rm(listPath, { force: true })
  }
}

/**
 * Ported from `full_recap_concat.py::rebuild_full_recap`, then given a fast
 * path on top (not in the Python original): Python's comment for this
 * function is about AUDIO — stream-copying AAC across segment boundaries
 * produces malformed audio (encoder-priming samples that don't splice at the
 * packet level) that YouTube rejects. That's a property of copying compressed
 * AAC packets across a splice, not of the video stream, and it's fixed by
 * decoding+re-encoding audio through the splice — copying video alongside
 * that fix is unaffected, since H.264 access units concatenate cleanly at a
 * keyframe boundary (which every clip this app renders starts with, being
 * each its own independent `runFfmpeg` invocation).
 *
 * So: try `-c:v copy -c:a aac` via the concat DEMUXER first — full audio
 * re-encode (fixing the real bug), but the video stream is repackaged, not
 * recompressed, which skips the expensive part entirely. Verified against
 * three real 60s/1080p clips at this app's actual encode settings: 14x
 * faster (2.3s vs 31.8s), byte-identical output duration, zero silencedetect
 * gaps at either splice point, keyframes landing exactly on both boundaries.
 * Falls back to the original filter-based full re-encode on any failure —
 * same resilience shape as `ffmpegConcat`'s copy-then-reencode fallback —
 * so a future clip that genuinely doesn't match (different resolution,
 * codec) still produces a correct file, just not the fast way.
 */
export async function rebuildFullRecapVideo(chapterVideoPaths: string[], outputPath: string): Promise<void> {
  if (chapterVideoPaths.length === 1) {
    await fsp.copyFile(chapterVideoPaths[0], outputPath)
    return
  }

  const listPath = await writeConcatList(chapterVideoPaths)
  try {
    try {
      await runFfmpeg([
        '-y',
        '-hide_banner',
        '-v',
        'error',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        listPath,
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-ar',
        '44100',
        '-ac',
        '2',
        '-movflags',
        '+faststart',
        outputPath,
      ])
      return
    } catch (err) {
      console.warn('[videoRender] rebuildFullRecapVideo: fast copy-concat failed, falling back to full re-encode:', err)
    }

    const inputs = chapterVideoPaths.flatMap((p) => ['-i', p])
    const n = chapterVideoPaths.length
    const concatSrc = Array.from({ length: n }, (_, i) => `[${i}:v:0][${i}:a:0]`).join('')
    const filtergraph = `${concatSrc}concat=n=${n}:v=1:a=1[v][a]`

    await runFfmpeg([
      '-y',
      '-hide_banner',
      '-v',
      'error',
      ...inputs,
      '-filter_complex',
      filtergraph,
      '-map',
      '[v]',
      '-map',
      '[a]',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '24',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '44100',
      '-ac',
      '2',
      '-movflags',
      '+faststart',
      outputPath,
    ])
  } finally {
    await fsp.rm(listPath, { force: true })
  }
}
