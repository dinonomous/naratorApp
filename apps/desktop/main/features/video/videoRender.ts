import fsp from 'fs/promises'
import { videoEncodeSettings } from '~/core/config'
import { tmpFile } from '~/shared/storage'
import { CONCURRENT_FFMPEG_FLAGS, runFfmpeg } from '~/shared/media/ffmpeg'
import type { RawImage } from '~/shared/media/rawImage'
import { FPS, OUT_H, OUT_W } from './kenBurnsGeometry'
import { sceneExpr, transitionFilter, type SceneSpec } from './scene'
import { renderKenBurnsLayers } from './kenBurnsRender'

/**
 * ffmpeg evaluates the filter-graph expressions itself at render time — treat
 * these strings as literal, not as arithmetic to re-derive. See
 * kenBurnsGeometry.ts's header.
 *
 * **These clips are encoded on the CPU on purpose. Hardware encoding does not
 * help this workload and was measured, not assumed:**
 *
 *  - The encode is nearly free. One 5s 1080p24 clip takes 1.74s with the filter
 *    graph alone (`-f null -`) and 1.71-1.80s with libx264 on the end. There is
 *    no encode cost to offload.
 *  - `h264_vaapi` measured 1.85s against libx264's 1.80s — slower, because the
 *    software filter graph has to `hwupload` every frame, and larger output at
 *    the same nominal quality.
 *  - The real cost is `scale=eval=frame` (1.53s of the 1.74s): the Ken Burns
 *    zoom re-scales the foreground on every frame from an expression in `t`.
 *    No ffmpeg GPU scaler takes a per-frame expression — `scale_vaapi`,
 *    `scale_cuda` and `scale_vulkan` take fixed sizes, and `libplacebo`'s `w`/
 *    `h` expressions reject `t` and `n` outright (verified: "Error when
 *    evaluating the expression"), because it evaluates them once at config time.
 *
 * So the win here was thread pinning, not hardware: see CONCURRENT_FFMPEG_FLAGS.
 * Revisit only if the effect stops needing per-frame scaling.
 */

export interface PanelClipSpec {
  /** The panel's own pixels. Decoded, not a file: the layer renderer's first act is to resample them. */
  image: RawImage
  /** What this clip looks like — see scene.ts. The editor's monitor draws from the same spec. */
  scene: SceneSpec
  audioPath: string
  audioDurationSeconds: number
  pause: number
  audioFadeInS: number
  audioFadeOutS: number
  outputPath: string
  /** The prepared watermark PNG (watermarkRender.ts), overlaid last so it holds steady through the fade. */
  watermark?: { path: string; x: number; y: number } | null
  signal?: AbortSignal
}

/** Renders one panel clip to `spec.outputPath` via a single ffmpeg invocation. */
export async function renderPanelClip(spec: PanelClipSpec): Promise<void> {
  // .tiff, not .png — see LAYER_FORMAT in kenBurnsRender.ts.
  const bgPath = tmpFile('.tiff')
  const fgPath = tmpFile('.tiff')
  try {
    await renderKenBurnsLayers(spec.image, spec.scene, bgPath, fgPath)

    const duration = spec.scene.duration
    const expr = sceneExpr(spec.scene)

    let filterComplex =
      `[1:v]scale=w='${expr.w}':h='${expr.h}':eval=frame:flags=lanczos[fgscaled];` +
      `[0:v][fgscaled]overlay=x='${expr.x}':y='${expr.y}':eval=frame`
    const fade = transitionFilter(spec.scene)
    if (fade) filterComplex += `,${fade}`
    // Input 3, after the audio, so `-map 2:a` stays put.
    if (spec.watermark) filterComplex += `[base];[base][3:v]overlay=x=${spec.watermark.x}:y=${spec.watermark.y}`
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
      ...CONCURRENT_FFMPEG_FLAGS,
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
      ...(spec.watermark ? ['-loop', '1', '-t', String(duration), '-i', spec.watermark.path] : []),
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

    await runFfmpeg(args, { signal: spec.signal })
  } finally {
    await fsp.rm(bgPath, { force: true })
    await fsp.rm(fgPath, { force: true })
  }
}

/**
 * Sums the chapter's audio layers (SFX, ambience — see audioMix.ts) onto an
 * already-rendered chapter video.
 *
 * The video stream is COPIED, never re-encoded: layers change nothing about the
 * picture, and re-compressing 7 minutes of 1080p to add a two-second sound
 * would be the most expensive no-op in the pipeline. Only the audio is decoded,
 * mixed and re-encoded, which takes seconds — the same trick, and the same
 * reasoning, as `alignAudioForConcat`.
 */
export async function mixAudioLayers(
  chapterVideoPath: string,
  layerPaths: string[],
  filterGraph: string,
  outputPath: string,
  signal?: AbortSignal,
): Promise<void> {
  await runFfmpeg(
    [
      '-y',
      '-hide_banner',
      '-v',
      'error',
      '-i',
      chapterVideoPath,
      ...layerPaths.flatMap((p) => ['-i', p]),
      '-filter_complex',
      filterGraph,
      '-map',
      '0:v',
      '-map',
      '[aout]',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      // amix runs to its longest input; the picture decides where the file ends.
      '-shortest',
      '-movflags',
      '+faststart',
      outputPath,
    ],
    { signal },
  )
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
export async function renderEndCredits(backgroundVideoPath: string, narrationAudioPath: string, outputPath: string): Promise<void> {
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
