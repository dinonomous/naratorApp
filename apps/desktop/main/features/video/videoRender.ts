import fsp from 'fs/promises'
import path from 'path'
import { createWorkLimiter } from '~/shared/workLimiter'
import { runWithConcurrencyLimit } from './renderConcurrency'
import { performanceProfile } from '~/shared/settings/performance'
import { videoEncodeSettings } from '~/core/config'
import { tmpFile } from '~/shared/storage'
import {
  AAC_192K,
  CONCURRENT_FFMPEG_FLAGS,
  CONCURRENT_FFMPEG_OUTPUT_FLAGS,
  FASTSTART,
  FFMPEG_QUIET,
  probeStreams,
  runFfmpeg,
} from '~/shared/media/ffmpeg'
import { correctedGainDb, limiterFilter, limiterGainDb, masterFilter, measureLoudness, MIX_LEVELS } from '~/shared/media/loudness'
import type { RawImage } from '~/shared/media/rawImage'
import { FPS, OUT_H, OUT_W } from './kenBurnsGeometry'
import { sceneExpr, transitionFilter, type SceneSpec } from './scene'
import { renderKenBurnsForeground, renderKenBurnsLayers } from './kenBurnsRender'
import { loopTimeline } from '~/shared/media/panelAnimation'
import { OUTPUT_AUDIO_RATE } from './audioMix'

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
  /** Omitted = a video-only clip (a short's picture; its voice and music are mixed over the concat). */
  audioPath?: string
  audioDurationSeconds?: number
  pause?: number
  audioFadeInS?: number
  audioFadeOutS?: number
  outputPath: string
  /** An animated panel's frames (plan 36; `image` is frame 0). The foreground loops them; the background stays still. */
  animation?: { delaysMs: number[]; frame(k: number): Promise<RawImage> } | null
  /** The prepared watermark PNG (watermarkRender.ts), overlaid last so it holds steady through the fade. */
  watermark?: { path: string; x: number; y: number } | null
  signal?: AbortSignal
}

const withClipSlot = createWorkLimiter(() => performanceProfile().ffmpegSlots)

/** Admit before loading pixels so concurrent exports cannot accumulate prepared frames. */
export function renderPanelClip(prepare: () => Promise<PanelClipSpec>, signal?: AbortSignal): Promise<void> {
  return withClipSlot(async () => {
    signal?.throwIfAborted()
    const spec = await prepare()
    signal?.throwIfAborted()
    await renderPreparedPanelClip({ ...spec, signal })
  }, signal)
}

async function renderPreparedPanelClip(spec: PanelClipSpec): Promise<void> {
  // .tiff, not .png — see LAYER_FORMAT in kenBurnsRender.ts.
  const bgPath = tmpFile('.tiff')
  const fgPath = tmpFile('.tiff')
  const frameDir = tmpFile('-frames')
  try {
    await renderKenBurnsLayers(spec.image, spec.scene, bgPath, fgPath)

    const duration = spec.scene.duration
    const expr = sceneExpr(spec.scene)
    const fgInput = spec.animation
      ? ['-f', 'concat', '-safe', '0', '-i', await animatedForeground(spec, spec.animation, frameDir)]
      : ['-loop', '1', '-t', String(duration), '-i', fgPath]

    let filterComplex =
      // fps first: the concat list only has a frame per change, and the zoom below must move every output frame.
      `[1:v]${spec.animation ? `fps=${spec.scene.frame.fps},` : ''}scale=w='${expr.w}':h='${expr.h}':eval=frame:flags=lanczos[fgscaled];` +
      `[0:v][fgscaled]overlay=x='${expr.x}':y='${expr.y}':eval=frame`
    const fade = transitionFilter(spec.scene)
    if (fade) filterComplex += `,${fade}`
    // Input 3, after the audio, so `-map 2:a` stays put (input 2 on a video-only clip).
    if (spec.watermark) filterComplex += `[base];[base][${spec.audioPath ? 3 : 2}:v]overlay=x=${spec.watermark.x}:y=${spec.watermark.y}`
    filterComplex += '[outv]'

    const afParts: string[] = []
    if ((spec.audioFadeInS ?? 0) > 0) afParts.push(`afade=t=in:st=0:d=${spec.audioFadeInS}`)
    if ((spec.audioFadeOutS ?? 0) > 0) {
      const fadeOutStart = Math.max(0, (spec.audioDurationSeconds ?? 0) - spec.audioFadeOutS!)
      afParts.push(`afade=t=out:st=${fadeOutStart}:d=${spec.audioFadeOutS}`)
    }
    if ((spec.pause ?? 0) > 0) afParts.push(`adelay=${Math.round(spec.pause! * 1000)}:all=1`)

    const { preset, crf } = videoEncodeSettings()
    const args = [
      '-y',
      ...CONCURRENT_FFMPEG_FLAGS,
      // The overlay runs at the background's rate; at ffmpeg's default 25 an animation lands up to 2 frames late.
      ...(spec.animation ? ['-framerate', String(spec.scene.frame.fps)] : []),
      '-loop',
      '1',
      '-t',
      String(duration),
      '-i',
      bgPath,
      ...fgInput,
      ...(spec.audioPath ? ['-i', spec.audioPath] : []),
      ...(spec.watermark ? ['-loop', '1', '-t', String(duration), '-i', spec.watermark.path] : []),
      '-filter_complex',
      filterComplex,
    ]
    if (spec.audioPath && afParts.length > 0) args.push('-af', afParts.join(','))
    args.push(
      '-map',
      '[outv]',
      ...(spec.audioPath ? ['-map', '2:a'] : []),
      '-t',
      String(duration),
      '-r',
      String(spec.scene.frame.fps),
      '-c:v',
      'libx264',
      ...CONCURRENT_FFMPEG_OUTPUT_FLAGS,
      '-preset',
      preset,
      '-crf',
      String(crf),
      '-pix_fmt',
      'yuv420p',
      ...(spec.audioPath ? ['-c:a', 'aac', '-shortest'] : ['-an']),
      spec.outputPath,
    )

    await runFfmpeg(args, { signal: spec.signal })
  } finally {
    await fsp.rm(bgPath, { force: true })
    await fsp.rm(fgPath, { force: true })
    await fsp.rm(frameDir, { recursive: true, force: true })
  }
}

/** Renders each animation frame's foreground layer and returns an ffmpeg concat list looping them for the clip. */
async function animatedForeground(spec: PanelClipSpec, animation: NonNullable<PanelClipSpec['animation']>, dir: string): Promise<string> {
  await fsp.mkdir(dir, { recursive: true })
  const files: string[] = []
  for (let k = 0; k < animation.delaysMs.length; k++) {
    spec.signal?.throwIfAborted()
    files.push(path.join(dir, `fg_${k}.tiff`))
    await renderKenBurnsForeground(await animation.frame(k), spec.scene, files[k])
  }
  const quote = (file: string) => `'${file.replace(/'/g, "'\\''")}'`
  const timeline = loopTimeline(animation.delaysMs, spec.scene.duration)
  const lines = [
    'ffconcat version 1.0',
    ...timeline.flatMap((e) => [`file ${quote(files[e.frame])}`, `duration ${e.durationS.toFixed(3)}`]),
  ]
  // The concat demuxer drops the last entry's duration unless the file is listed once more.
  lines.push(`file ${quote(files[timeline[timeline.length - 1]?.frame ?? 0])}`)
  const list = path.join(dir, 'frames.txt')
  await fsp.writeFile(list, lines.join('\n') + '\n')
  return list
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
      ...FFMPEG_QUIET,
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
      ...AAC_192K,
      // amix runs to its longest input; the picture decides where the file ends.
      '-shortest',
      ...FASTSTART,
      outputPath,
    ],
    { signal },
  )
}

/**
 * Masters a finished video's audio to the platform loudness (MIX_LEVELS.master)  IN PLACE: a quiet video is not
 * turned up by the platform, so ours would play ~7 dB under everything else.
 *
 * Two passes: measure, then one fixed linear gain (loudnorm's own dynamic mode pumps). The video stream is
 * COPIED, never re-encoded, same as `mixAudioLayers`. loudnorm resamples to 192 kHz unless told otherwise, so
 * the file's own rate and layout are pinned back: the concat demuxer's audio-match check (alignAudioForConcat)
 * then sees what it saw before mastering.
 */
export async function masterVideoAudio(videoPath: string, signal?: AbortSignal): Promise<void> {
  const measured = await measureLoudness(videoPath, signal)
  const info = await probeStreams(videoPath, signal)
  const mastered = tmpFile('.mp4')
  // Always from the ORIGINAL file: a correction pass must not re-encode a re-encode.
  const write = (filter: string) =>
    runFfmpeg(
      [
        ...FFMPEG_QUIET,
        '-i',
        videoPath,
        '-map',
        '0:v',
        '-map',
        '0:a',
        '-c:v',
        'copy',
        '-af',
        filter,
        ...AAC_192K,
        '-ar',
        info?.sampleRate ?? String(OUTPUT_AUDIO_RATE),
        ...FASTSTART,
        mastered,
      ],
      { signal },
    )
  try {
    await write(masterFilter(measured, MIX_LEVELS.master))
    // The limiter branch loses loudness to the peaks it shaves; one correction pass puts it back on target.
    const firstGainDb = limiterGainDb(measured, MIX_LEVELS.master)
    if (firstGainDb !== null) {
      const after = await measureLoudness(mastered, signal)
      const corrected = correctedGainDb(firstGainDb, after, MIX_LEVELS.master.lufs)
      console.info(
        `[video] limiter master measured ${after.integratedLufs ?? '?'} LUFS` +
          (corrected === null ? '' : `, correcting gain ${firstGainDb.toFixed(2)} -> ${corrected.toFixed(2)} dB`),
      )
      if (corrected !== null) await write(limiterFilter(corrected))
    }
    await fsp.rename(mastered, videoPath)
    console.info(`[video] mastered audio ${measured.integratedLufs ?? '?'} -> ${MIX_LEVELS.master.lufs} LUFS`)
  } catch (err) {
    await fsp.rm(mastered, { force: true }).catch(() => {})
    throw err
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
  signal?: AbortSignal,
): Promise<void> {
  const { preset, crf } = videoEncodeSettings()
  await runFfmpeg(
    [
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
      '-threads:v',
      String(performanceProfile().cpuThreads),
      '-preset',
      preset,
      '-crf',
      String(crf),
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      outputPath,
    ],
    { signal },
  )
  await masterVideoAudio(outputPath, signal)
}

/**
 * One clip per item, as many at once as there are ffmpeg slots (app-wide, so two chapters rendering split them).
 * `spec(item, i)` describes clip `i`; it runs inside the slot, so a crop and its layers are not prepared far
 * ahead of the encode. The first failure stops scheduling and the active clips finish before it is thrown.
 */
export function renderClips<T>(
  items: T[],
  signal: AbortSignal | undefined,
  spec: (item: T, i: number) => Promise<PanelClipSpec>,
  onClip?: () => void,
): Promise<void> {
  return runWithConcurrencyLimit(items, performanceProfile().ffmpegSlots, async (item, i) => {
    await renderPanelClip(() => spec(item, i), signal)
    onClip?.()
  })
}
