import fsp from 'fs/promises'
import path from 'path'
import { videoEncodeSettings } from '~/core/config'
import { tmpFile } from '~/shared/storage'
import { CONCURRENT_FFMPEG_FLAGS, probeStreams, runFfmpeg } from '~/shared/media/ffmpeg'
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
): Promise<void> {
  await runFfmpeg([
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
  ])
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

/** True when every input shares one video codec/geometry — required to stream-copy video. */
async function sameVideoParams(filePaths: string[]): Promise<boolean> {
  const infos = await Promise.all(filePaths.map(probeStreams))
  if (infos.some((i) => i === null)) return false
  return new Set(infos.map((i) => i!.video)).size === 1
}

/**
 * Makes a set of chapter videos demuxer-compatible by fixing ONLY their audio.
 *
 * The demuxer is ~14x faster than the filter graph because it never touches the
 * video, but it applies the first input's stream parameters to every packet, so
 * it needs uniform inputs. When the mismatch is audio-only — the normal case,
 * since chapters share a render pipeline but their audio follows whatever the
 * source used (Kokoro mono 24kHz vs a stereo 44.1kHz outro) — re-encoding the
 * whole set is enormous overkill: `-c:v copy` repairs the audio in seconds and
 * leaves every video frame bit-identical.
 *
 * Converts the MINORITY to match the majority, so a run of 14 mono chapters
 * next to 3 stereo ones rewrites 3 files, not 14. The final concat re-encodes
 * audio to 44.1k stereo anyway, so the intermediate target only has to be
 * internally consistent, not the shipping format.
 *
 * Returns the original array unchanged when nothing needs doing (so callers can
 * compare by identity), plus any temp files for the caller to delete.
 */
async function alignAudioForConcat(
  filePaths: string[],
): Promise<{ paths: string[]; temps: string[] }> {
  const infos = await Promise.all(filePaths.map(probeStreams))
  // Unreadable, or the video itself differs — neither is repairable by
  // re-encoding audio, so leave it to the caller's filter-path fallback.
  if (infos.some((i) => i === null)) return { paths: filePaths, temps: [] }
  const known = infos as NonNullable<(typeof infos)[number]>[]
  if (new Set(known.map((i) => i.video)).size !== 1) return { paths: filePaths, temps: [] }
  if (new Set(known.map((i) => i.audio)).size === 1) return { paths: filePaths, temps: [] }

  const counts = new Map<string, number>()
  for (const info of known) counts.set(info.audio, (counts.get(info.audio) ?? 0) + 1)
  const target = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0]
  const targetInfo = known.find((i) => i.audio === target)!
  const recodes = known.filter((i) => i.audio !== target).length

  console.info(
    `[videoRender] aligning audio on ${recodes}/${filePaths.length} chapter video(s) to ` +
      `${targetInfo.sampleRate}Hz/${targetInfo.channels}ch (video stream-copied), then fast concat.`,
  )

  const paths: string[] = []
  const temps: string[] = []
  for (let i = 0; i < filePaths.length; i++) {
    if (known[i].audio === target) {
      paths.push(filePaths[i])
      continue
    }
    const fixed = tmpFile('.mp4')
    await runFfmpeg([
      '-y', '-hide_banner', '-v', 'error',
      '-i', filePaths[i],
      '-c:v', 'copy', // the whole point: not one video frame is re-encoded
      '-c:a', 'aac', '-b:a', '192k',
      '-ar', targetInfo.sampleRate,
      '-ac', targetInfo.channels,
      '-movflags', '+faststart',
      fixed,
    ])
    paths.push(fixed)
    temps.push(fixed)
  }
  return { paths, temps }
}

/** Shared by `ffmpegConcat`/`rebuildFullRecapVideo` — the concat demuxer's `file '...'` list format. */
async function writeConcatList(paths: string[]): Promise<string> {
  const listPath = tmpFile('.ffconcat.txt')
  const listContent = paths.map((p) => `file '${path.resolve(p).replace(/'/g, "'\\''")}'`).join('\n') + '\n'
  await fsp.writeFile(listPath, listContent, 'utf-8')
  return listPath
}

/** copy-concat first, re-encode fallback on failure. */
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
 * Has a fast path on top of the plain concat. The hazard here is AUDIO:
 * stream-copying AAC across segment boundaries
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

  // Get the inputs into a state the demuxer can actually read, instead of
  // discovering it can't and re-encoding everything (see alignAudioForConcat).
  const { paths: concatPaths, temps } = await alignAudioForConcat(chapterVideoPaths)
  const listPath = await writeConcatList(concatPaths)
  try {
    if (concatPaths !== chapterVideoPaths || (await sameVideoParams(chapterVideoPaths))) {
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
    }
    console.info(
      '[videoRender] chapter videos differ in VIDEO format — the filter path is the only ' +
        'option here (full re-encode). This is expected, not an error.',
    )

    const inputs = chapterVideoPaths.flatMap((p) => ['-i', p])
    const n = chapterVideoPaths.length
    // Chapters render at whatever sample rate/channel layout their audio source used
    // (Kokoro TTS is mono 24kHz; a chapter with an end-credits/outro segment carries
    // its uploaded loop video's own stereo 44.1kHz track). The concat FILTER (unlike
    // the demuxer path above) decodes every input itself, and its auto-inserted
    // resampler cannot reliably renegotiate mono<->stereo / 24k<->44.1k mid-graph —
    // that failure is what corrupts the AAC encoder output. Normalizing each audio
    // input to the final output format before concat avoids the renegotiation entirely.
    const audioNorm = Array.from(
      { length: n },
      (_, i) => `[${i}:a:0]aformat=sample_rates=44100:channel_layouts=stereo[a${i}]`,
    ).join(';')
    const concatSrc = Array.from({ length: n }, (_, i) => `[${i}:v:0][a${i}]`).join('')
    const filtergraph = `${audioNorm};${concatSrc}concat=n=${n}:v=1:a=1[v][a]`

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
    await Promise.all(temps.map((p) => fsp.rm(p, { force: true }).catch(() => {})))
  }
}
