import fsp from 'fs/promises'
import path from 'path'
import { videoEncodeSettings } from '~/core/config'
import { performanceProfile } from '~/shared/settings/performance'
import { FPS } from './kenBurnsGeometry'
import { tmpFile } from '~/shared/storage'
import { AAC_192K, FASTSTART, FFMPEG_QUIET, probeDuration, probeStreams, runFfmpeg } from '~/shared/media/ffmpeg'
import { MASTER_LIMITER, MIX_LEVELS, measureLoudness, needsMastering, segmentGainExpr } from '~/shared/media/loudness'
import { OUTPUT_AUDIO_RATE } from './audioMix'

/**
 * Stitching finished videos together: the chapter's clips into one video, and chapter videos into a recap or a
 * range video. Split from videoRender.ts (which makes the clips) because the concerns are different — this
 * half is about demuxer compatibility and when a full re-encode is unavoidable.
 */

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
 * Also says whether every input shares one video format, which the demuxer needs (it stays false for a file
 * ffprobe cannot read). Returns any temp files for the caller to delete.
 */
async function alignAudioForConcat(
  filePaths: string[],
  signal?: AbortSignal,
): Promise<{ paths: string[]; temps: string[]; sameVideo: boolean }> {
  const infos = await Promise.all(filePaths.map((p) => probeStreams(p, signal)))
  // Unreadable, or the video itself differs — neither is repairable by
  // re-encoding audio, so leave it to the caller's filter-path fallback.
  if (infos.some((i) => i === null)) return { paths: filePaths, temps: [], sameVideo: false }
  const known = infos as NonNullable<(typeof infos)[number]>[]
  if (new Set(known.map((i) => i.video)).size !== 1) return { paths: filePaths, temps: [], sameVideo: false }
  if (new Set(known.map((i) => i.audio)).size === 1) return { paths: filePaths, temps: [], sameVideo: true }

  const counts = new Map<string, number>()
  for (const info of known) counts.set(info.audio, (counts.get(info.audio) ?? 0) + 1)
  const target = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0]
  const targetInfo = known.find((i) => i.audio === target)!
  const recodes = known.filter((i) => i.audio !== target).length

  console.info(
    `[videoConcat] aligning audio on ${recodes}/${filePaths.length} chapter video(s) to ` +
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
    await runFfmpeg(
      [
        ...FFMPEG_QUIET,
        '-i',
        filePaths[i],
        '-c:v',
        'copy', // the whole point: not one video frame is re-encoded
        ...AAC_192K,
        '-ar',
        targetInfo.sampleRate,
        '-ac',
        targetInfo.channels,
        ...FASTSTART,
        fixed,
      ],
      { signal },
    )
    paths.push(fixed)
    temps.push(fixed)
  }
  return { paths, temps, sameVideo: true }
}

/** Shared by `ffmpegConcat`/`concatMastered`/`concatCopy` — the concat demuxer's `file '...'` list format. */
async function writeConcatList(paths: string[]): Promise<string> {
  const listPath = tmpFile('.ffconcat.txt')
  const listContent = paths.map((p) => `file '${path.resolve(p).replace(/'/g, "'\\''")}'`).join('\n') + '\n'
  await fsp.writeFile(listPath, listContent, 'utf-8')
  return listPath
}

/** copy-concat first, re-encode fallback on failure. */
export async function ffmpegConcat(tempPaths: string[], outputPath: string, signal?: AbortSignal): Promise<void> {
  if (tempPaths.length === 1) {
    await fsp.copyFile(tempPaths[0], outputPath)
    return
  }

  const listPath = await writeConcatList(tempPaths)

  try {
    try {
      await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', outputPath], { signal })
      return
    } catch (err) {
      // A Stop must not fall through to the re-encode below.
      if (signal?.aborted) throw err
      const { preset, crf } = videoEncodeSettings()
      await runFfmpeg(
        [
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
          '-threads:v',
          String(performanceProfile().cpuThreads),
          outputPath,
        ],
        { signal },
      )
    }
  } finally {
    await fsp.rm(listPath, { force: true })
  }
}

/**
 * Joins stored videos into one, every piece at the master loudness (ranges, whose intro and end credits were
 * rendered at other levels). Each input is measured; when all are on target it is the plain join, otherwise one
 * audio pass over the joined file gives each piece its own gain. Stored assets are never rewritten.
 */
export async function concatMastered(storedPaths: string[], outputPath: string, signal?: AbortSignal): Promise<void> {
  // Stored videos made before mastering sit ~7 dB low, and a copy-concat keeps levels, so a range would jump at each
  // old/new boundary. Stored assets are never rewritten and never copied: ONE audio pass over the joined file
  // gives each piece its own gain. All pieces on target = the plain concat, no extra pass.
  const measured = []
  for (const p of storedPaths) measured.push(await measureLoudness(p, signal))
  const outliers = measured.filter(needsMastering).length
  console.info(`[videoConcat] ${outliers}/${storedPaths.length} input(s) need mastering for the concat`)
  if (outliers === 0) return concatPlain(storedPaths, outputPath, signal)

  const joined = storedPaths.length === 1 ? null : tmpFile('.mp4')
  try {
    if (joined) await concatAligned(storedPaths, joined, signal)
    const source = joined ?? storedPaths[0]
    const segments: { seconds: number; gainDb: number }[] = []
    for (const [i, p] of storedPaths.entries()) {
      const seconds = (await probeDuration(p, signal)) ?? 0
      const gainDb = needsMastering(measured[i]) ? MIX_LEVELS.master.lufs - measured[i].integratedLufs! : 0
      segments.push({ seconds, gainDb })
    }
    const info = await probeStreams(source, signal)
    await runFfmpeg(
      [
        ...FFMPEG_QUIET,
        '-i',
        source,
        '-map',
        '0:v',
        '-map',
        '0:a',
        '-c:v',
        'copy',
        '-af',
        `volume='${segmentGainExpr(segments)}':eval=frame,${MASTER_LIMITER}`,
        ...AAC_192K,
        '-ar',
        info?.sampleRate ?? String(OUTPUT_AUDIO_RATE),
        ...FASTSTART,
        outputPath,
      ],
      { signal },
    )
  } finally {
    if (joined) await fsp.rm(joined, { force: true }).catch(() => {})
  }
}

/**
 * Joins finished chapter videos by copying every stream: no video frame and no audio sample is re-encoded, so it runs
 * at disk speed (three chapters, 7 min: 0.18 s, against 6.3 s for the same join with the audio re-encoded). Each
 * chapter keeps the volume it was rendered at. Audio that differs from the majority is re-encoded alone first
 * (alignAudioForConcat); a video stream that differs falls back to the re-encoding filter path.
 */
export async function concatCopy(chapterVideoPaths: string[], outputPath: string, signal?: AbortSignal): Promise<void> {
  if (chapterVideoPaths.length === 1) {
    await fsp.copyFile(chapterVideoPaths[0], outputPath)
    return
  }
  const { paths, temps, sameVideo } = await alignAudioForConcat(chapterVideoPaths, signal)
  try {
    if (!sameVideo) return await concatAligned(chapterVideoPaths, outputPath, signal)
    const listPath = await writeConcatList(paths)
    try {
      await runFfmpeg([...FFMPEG_QUIET, '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', ...FASTSTART, outputPath], { signal })
    } finally {
      await fsp.rm(listPath, { force: true })
    }
  } finally {
    await Promise.all(temps.map((p) => fsp.rm(p, { force: true }).catch(() => {})))
  }
}

async function concatPlain(storedPaths: string[], outputPath: string, signal?: AbortSignal): Promise<void> {
  if (storedPaths.length === 1) {
    await fsp.copyFile(storedPaths[0], outputPath)
    return
  }
  await concatAligned(storedPaths, outputPath, signal)
}

/**
 * The audio-re-encoding join. Copying compressed AAC across a splice can leave malformed audio (the encoder's
 * priming samples do not splice at the packet level) that YouTube rejects, so the audio is decoded and re-encoded
 * through the splice while the video is stream-copied, which skips the expensive half (14x faster than a full
 * re-encode, measured). Falls back to the filter-based full re-encode only when the video streams differ.
 */
async function concatAligned(chapterVideoPaths: string[], outputPath: string, signal?: AbortSignal): Promise<void> {
  // Get the inputs into a state the demuxer can actually read, instead of
  // discovering it can't and re-encoding everything (see alignAudioForConcat).
  const { paths: concatPaths, temps, sameVideo } = await alignAudioForConcat(chapterVideoPaths, signal)
  const listPath = await writeConcatList(concatPaths)
  try {
    if (sameVideo) {
      await runFfmpeg(
        [
          ...FFMPEG_QUIET,
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          listPath,
          '-c:v',
          'copy',
          ...AAC_192K,
          '-ar',
          String(OUTPUT_AUDIO_RATE),
          '-ac',
          '2',
          ...FASTSTART,
          outputPath,
        ],
        { signal },
      )
      return
    }
    console.info(
      '[videoConcat] chapter videos differ in VIDEO format — the filter path is the only ' +
        'option here (full re-encode). This is expected, not an error.',
    )

    const { preset, crf } = videoEncodeSettings()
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
      (_, i) => `[${i}:a:0]aformat=sample_rates=${OUTPUT_AUDIO_RATE}:channel_layouts=stereo[a${i}]`,
    ).join(';')
    const concatSrc = Array.from({ length: n }, (_, i) => `[${i}:v:0][a${i}]`).join('')
    const filtergraph = `${audioNorm};${concatSrc}concat=n=${n}:v=1:a=1[v][a]`

    await runFfmpeg(
      [
        ...FFMPEG_QUIET,
        ...inputs,
        '-filter_complex',
        filtergraph,
        '-map',
        '[v]',
        '-map',
        '[a]',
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
        '-r',
        String(FPS),
        ...AAC_192K,
        '-ar',
        String(OUTPUT_AUDIO_RATE),
        '-ac',
        '2',
        ...FASTSTART,
        outputPath,
      ],
      { signal },
    )
  } finally {
    await fsp.rm(listPath, { force: true })
    await Promise.all(temps.map((p) => fsp.rm(p, { force: true }).catch(() => {})))
  }
}
