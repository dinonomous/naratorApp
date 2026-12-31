import fsp from 'fs/promises'
import { videoEncodeSettings } from '~/core/config'
import { createHash } from 'node:crypto'
import { performanceProfile } from '~/shared/settings/performance'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelRotationsRepo from '~/shared/db/repository/panelRotations'
import * as seriesRepo from '~/shared/db/repository/series'
import * as shortsRepo from '~/shared/db/repository/shorts'
import { DEFAULT_LANGUAGE, getLanguage } from '~/shared/language'
import { effectiveTrim } from '~/shared/media/panelImage'
import { AAC_192K, FASTSTART, FFMPEG_QUIET, runFfmpeg } from '~/shared/media/ffmpeg'
import { levelGain, measureLoudness } from '~/shared/media/loudness'
import { encodeWavPCM16 } from '~/shared/media/wav'
import { resolvePath, tmpFile } from '~/shared/storage'
import { replaceAsset } from '~/shared/storage/lifecycle'
import { cleanKey } from '~/features/cleaning/clean'
import { clipPicture } from '~/features/video/clipPicture'
import { ensureAnalysis } from '~/features/music/analysis'
import { MUSIC } from '~/features/music/music.config'
import { storedBeats } from '~/features/music/beats'
import { splitWords } from '~/features/subtitles/align/tokenize'
import { spokenText, synthesizeAligned } from '~/features/tts/ttsSynth'
import { profileKey } from '~/features/tts/voiceProfile'
import { voiceProfileFor } from '~/features/tts/voiceSettings'
import { mixFilterGraph, OUTPUT_AUDIO_RATE, type AudioLayerClip } from '~/features/video/audioMix'
import { VERTICAL } from '~/features/video/kenBurnsGeometry'
import { buildScene } from '~/features/video/scene'
import { ffmpegConcat } from '~/features/video/videoConcat'
import { masterVideoAudio, mixAudioLayers, renderClips } from '~/features/video/videoRender'
import { watermarkKey } from '~/features/video/watermark'
import { appWatermark, prepareWatermark } from '~/features/video/watermarkRender'
import type { Short } from '~/shared/db/schema'
import { normalizeShortScript, parseShortScript, type ShortScript } from '~/features/shorts/script'
import { renderCaptionList } from '~/features/shorts/captionRender'
import { SHORTS } from '~/features/shorts/shorts.config'
import {
  buildTimeline,
  mapScriptWords,
  shotFrames,
  spliceSilence,
  voiceText,
  type MusicInput,
  type Timeline,
} from '~/features/shorts/timeline'

/**
 * Renders a short (plan 32, S5) to two files: with music, and voice only (for adding a platform's trending
 * audio). Orchestration, so it lives in pipeline/: it reaches tts, music, subtitles and video.
 *
 *   validate -> voice the whole script ONCE -> word times -> timeline (splices, shots, music offset)
 *   -> one video-only clip per shot -> concat -> voice onto the picture -> [music mixed in, ducked] -> master
 *
 * `status` is 'rendering' while it runs (startup reclaims one a quit cut off), then 'rendered'
 * or 'failed' with the reason in `error`. An unchanged `render_key` with both files present returns at once.
 */

/** Everything that changes a pixel or a sample of either file. */
function renderKey(row: Short, script: ShortScript, profile: string, dropSeconds: number | null, seriesSlug: string): string {
  const series = seriesRepo.getSeries(seriesSlug)
  const panelIds = new Set<number>()
  for (const s of script.sentences) for (const sh of s.shots) panelIds.add(sh.panelId)
  const panels = [...panelIds]
    .sort((a, b) => a - b)
    .map((id) => {
      const p = panelsRepo.getPanel(id)
      return p && [id, p.bboxX1, p.bboxY1, p.bboxX2, p.bboxY2, effectiveTrim(p), cleanKey(p, series), panelRotationsRepo.getForPanel(id)]
    })
  const material = JSON.stringify({
    v: 3,
    script,
    voiceSpeed: row.voiceSpeed,
    voiceBase: SHORTS.voice,
    voice: profile,
    music: row.musicAssetId,
    musicLevelDb: row.musicLevelDb,
    dropSeconds,
    panels,
    mark: watermarkKey(appWatermark()),
    mix: SHORTS.mix,
    timeline: SHORTS.timeline,
    captions: SHORTS.captions,
  })
  return createHash('sha256').update(material).digest('hex').slice(0, 16)
}

/**
 * The picture's clips joined, with `voice` laid under it (padded to the picture's length so nothing downstream ends
 * early) and the caption overlay (an ffconcat list of PNGs, or null) burned in. This is the reel's ONE extra video
 * encode: the clips were encoded once, and everything after this stream-copies the picture.
 */
async function muxVoice(
  picture: string,
  voice: string,
  captions: string | null,
  seconds: number,
  out: string,
  signal?: AbortSignal,
): Promise<void> {
  const { preset, crf } = videoEncodeSettings()
  await runFfmpeg(
    [
      ...FFMPEG_QUIET,
      '-i',
      picture,
      ...(captions ? ['-f', 'concat', '-safe', '0', '-i', captions] : []),
      '-i',
      voice,
      ...(captions ? ['-filter_complex', '[0:v][1:v]overlay=format=auto:eof_action=repeat[v]'] : []),
      '-map',
      captions ? '[v]' : '0:v',
      '-map',
      captions ? '2:a' : '1:a',
      '-af',
      `aresample=${OUTPUT_AUDIO_RATE},apad=whole_dur=${seconds.toFixed(3)}`,
      ...(captions
        ? [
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
            String(VERTICAL.fps),
          ]
        : ['-c:v', 'copy']),
      ...AAC_192K,
      '-t',
      seconds.toFixed(3),
      ...FASTSTART,
      out,
    ],
    { signal },
  )
}

/** Scratch files of one render: `tmp` makes one, `track` adopts one a helper made; all go when the render ends. */
interface Scratch {
  tmp: (ext: string) => string
  track: (path: string) => void
}

type Analysis = NonNullable<Awaited<ReturnType<typeof ensureAnalysis>>>
type Beats = NonNullable<ReturnType<typeof storedBeats>>

/** What syncing the reel to its music needs; null (with the reason logged) when the track, its analysis or a drop is missing. */
interface MusicSync {
  analysis: Analysis
  beats: Beats
  musicPath: string
  dropSeconds: number
}

/** The music's facts come first: they are part of the render key. */
async function planMusic(row: Short, tag: string): Promise<MusicSync | null> {
  if (!row.musicAssetId) return null
  const analysis = await ensureAnalysis(row.musicAssetId)
  const beats = analysis ? storedBeats(analysis) : null
  const musicPath = resolvePath(row.musicAssetId)
  const dropSeconds = row.dropSeconds ?? beats?.drops[0]?.at ?? null
  if (musicPath && analysis && beats && dropSeconds !== null) return { analysis, beats, musicPath, dropSeconds }
  console.warn(
    `${tag}: music not synced (${!musicPath ? 'file missing' : !analysis ? 'no analysis' : 'no drop found and none chosen'}); rendering without it`,
  )
  return null
}

/** The picture alone: one video-only clip per shot, on whole frames, joined by stream copy. */
async function renderPicture(timeline: Timeline, scratch: Scratch, signal?: AbortSignal): Promise<string> {
  const mark = await prepareWatermark(appWatermark(), VERTICAL)
  if (mark) scratch.track(mark.path)
  const frames = shotFrames(timeline.shots, timeline.durationSeconds, VERTICAL.fps)
  const clips = timeline.shots.map(() => scratch.tmp('.mp4'))
  await renderClips(timeline.shots, signal, async (shot, i) => {
    const panel = panelsRepo.getPanel(shot.panelId)
    const { image, animation } = panel ? await clipPicture(panel, signal) : { image: null, animation: null }
    if (!image) throw new Error(`Shot ${i + 1}: panel ${shot.panelId} could not be cropped from its chapter image`)
    return {
      image,
      animation,
      scene: buildScene(image.width, image.height, {
        duration: frames[i] / VERTICAL.fps,
        emotion: 'neutral',
        direction: i % 2 === 0 ? 'left-right' : 'right-left',
        zoomDirection: 'in',
        crossfadeDur: 0,
        effect: shot.effect,
        flash: shot.flash,
        frame: VERTICAL,
      }),
      outputPath: clips[i],
      watermark: mark,
      signal,
    }
  })
  // ffmpegConcat takes the demuxer's `-c copy` path, which needs no audio stream at all (its re-encode
  // fallback's `-c:a aac` is ignored when there is none); probeStreams is not involved.
  const picture = scratch.tmp('.mp4')
  await ffmpegConcat(clips, picture, signal)
  await Promise.all(clips.map((p) => fsp.rm(p, { force: true }).catch(() => {})))
  return picture
}

/** The voice-only reel with the track mixed in: levelled to the voice, ducked under it, and boosted at the drop. */
async function mixMusic(
  voiceOnly: string,
  sync: MusicSync,
  timeline: Timeline,
  voiceLufs: number | null,
  musicLevelDb: number,
  tag: string,
  scratch: Scratch,
  signal?: AbortSignal,
): Promise<string> {
  const { analysis, musicPath } = sync
  const offset = timeline.musicStartSeconds!
  const start = Math.max(0, -offset)
  const inPoint = Math.max(0, offset)
  const trackSeconds = analysis.durationSeconds ?? 0
  // Never longer than what the file still has or what the reel still needs; faded out at its end.
  const length = Math.min(trackSeconds > 0 ? trackSeconds - inPoint : Infinity, timeline.durationSeconds - start)
  const levelled = levelGain(
    { integratedLufs: analysis.loudnessLufs, truePeakDb: analysis.truePeakDb },
    'short-music',
    voiceLufs ?? undefined,
  )
  const gain = (levelled ?? MUSIC.gain.fallback) * 10 ** (musicLevelDb / 20)
  const layer: AudioLayerClip = {
    id: 1,
    start,
    duration: trackSeconds || null,
    length,
    offset: inPoint,
    loopSeconds: null,
    fade: Math.min(MUSIC.fadeSeconds, length / 3),
    gain,
    track: 0,
    label: null,
  }
  const graph = mixFilterGraph([layer], {
    duck: SHORTS.mix.duck,
    gainStep: { atSeconds: timeline.dropAtSeconds!, db: SHORTS.mix.dropBoostDb },
  })!
  const out = scratch.tmp('.mp4')
  await mixAudioLayers(voiceOnly, [musicPath], graph, out, signal)
  console.log(
    `${tag}: music mixed: reel ${start.toFixed(2)}-${(start + length).toFixed(2)} s from track ${inPoint.toFixed(2)} s, ` +
      `gain ${gain.toFixed(3)} (${levelled === null ? 'unmeasured, fallback' : `levelled to the voice, ${musicLevelDb >= 0 ? '+' : ''}${musicLevelDb} dB knob`}), ` +
      `ducked ratio ${SHORTS.mix.duck.ratio}, +${SHORTS.mix.dropBoostDb} dB at ${timeline.dropAtSeconds!.toFixed(2)} s`,
  )
  return out
}

/** An unchanged key with both files still stored means there is nothing to do. */
function isUpToDate(row: Short, key: string): boolean {
  return Boolean(
    row.renderKey === key &&
    row.status === 'rendered' &&
    row.videoAssetId &&
    row.voiceOnlyAssetId &&
    resolvePath(row.videoAssetId) &&
    resolvePath(row.voiceOnlyAssetId),
  )
}

export async function renderShort(shortId: number, signal?: AbortSignal): Promise<void> {
  const row = shortsRepo.getShort(shortId)
  if (!row) throw new Error(`No such short: ${shortId}`)
  // Startup reclaims a render a quit cut off, so a 'rendering' row here is a live one.
  if (row.status === 'rendering') throw new Error('This short is already rendering.')
  const tag = `[shorts] #${shortId}`
  const t0 = Date.now()
  const lap = (what: string) => console.log(`${tag}: ${what} (${((Date.now() - t0) / 1000).toFixed(1)} s in)`)
  const temps: string[] = []
  const track = (path: string) => void temps.push(path)
  const tmp = (ext: string) => {
    const p = tmpFile(ext)
    track(p)
    return p
  }
  const scratch: Scratch = { tmp, track }

  try {
    const series = seriesRepo.getSeries(row.seriesSlug)
    if (!series) throw new Error(`The short's series "${row.seriesSlug}" no longer exists.`)

    // 1. The script as it stands against today's panels.
    const stored = parseShortScript(row.script)
    const { script, problems } = normalizeShortScript(stored, {
      panels: panelsRepo.listPanelContext(row.seriesSlug, stored.chapters),
      seriesTitle: series.title,
    })
    if (problems.length > 0) throw new Error(`The script cannot be rendered: ${problems.join('; ')}`)

    const profile = voiceProfileFor(row.seriesSlug)

    // 2. Music facts first: they are part of the key.
    const sync = await planMusic(row, tag)
    const key = renderKey(row, script, profileKey(profile), sync?.dropSeconds ?? null, row.seriesSlug)
    if (isUpToDate(row, key)) {
      console.log(`${tag}: unchanged (key ${key}), nothing to render`)
      return
    }
    shortsRepo.updateShort(shortId, { status: 'rendering', error: null })
    console.log(
      `${tag}: render start, key ${key}, ${script.sentences.length} sentences, ${script.sentences.reduce((n, s) => n + s.shots.length, 0)} shots`,
    )

    // 3. The voice, once, and where each script word falls in it.
    const language = getLanguage(DEFAULT_LANGUAGE)
    const voice = voiceText(script)
    const aligned = await synthesizeAligned(voice.text, { profile, speed: SHORTS.voice.speed * row.voiceSpeed, signal })
    const voiceSeconds = aligned.samples.length / aligned.sampleRate
    const spans = mapScriptWords(voice.words, (w) => splitWords(spokenText(w, language)).length, aligned.words, voiceSeconds)
    lap(
      `voiced ${voice.words.length} words in ${voiceSeconds.toFixed(2)} s, ${aligned.words ? `${aligned.words.length} aligned` : 'NO alignment (estimated word times)'}`,
    )

    // 4. The timeline.
    const music: MusicInput | undefined = sync ? { beats: sync.beats.beats, bpm: sync.beats.bpm, dropSeconds: sync.dropSeconds } : undefined
    const timeline = buildTimeline(script, spans, voiceSeconds, music)
    console.log(
      `${tag}: timeline ${timeline.durationSeconds.toFixed(2)} s, ${timeline.shots.length} shots, ${timeline.splices.length} splice(s) ` +
        `(+${timeline.splices.reduce((n, s) => n + s.seconds, 0).toFixed(2)} s silence)` +
        (sync
          ? `, track drop ${sync.dropSeconds.toFixed(2)} s lands at reel ${timeline.dropAtSeconds!.toFixed(2)} s, music offset ${timeline.musicStartSeconds!.toFixed(2)} s, ${sync.beats.bpm ?? '?'} BPM`
          : ', no music sync'),
    )

    // 5. The voice with its silences, as one wav.
    const voiceWav = tmp('.wav')
    await fsp.writeFile(voiceWav, encodeWavPCM16(spliceSilence(aligned.samples, aligned.sampleRate, timeline.splices), aligned.sampleRate))
    const voiceLoudness = await measureLoudness(voiceWav, signal)
    console.log(`${tag}: voice ${voiceLoudness.integratedLufs ?? '?'} LUFS, true peak ${voiceLoudness.truePeakDb ?? '?'} dBTP`)

    // 6. The picture, one clip per shot.
    const picture = await renderPicture(timeline, scratch, signal)
    lap(`${timeline.shots.length} clips rendered`)

    // 7. Captions and voice onto the picture; that is the voice-only export, and the music's base.
    const captions = await renderCaptionList(script, timeline.words, timeline.durationSeconds, temps)
    lap(captions ? 'captions drawn' : 'no captions (no words)')
    const voiceOnly = tmp('.mp4')
    await muxVoice(picture, voiceWav, captions, timeline.durationSeconds, voiceOnly, signal)

    const withMusic = sync
      ? await mixMusic(voiceOnly, sync, timeline, voiceLoudness.integratedLufs, row.musicLevelDb, tag, scratch, signal)
      : voiceOnly

    // 8. Master both and store. With no music the two are the same file.
    await masterVideoAudio(voiceOnly, signal)
    if (withMusic !== voiceOnly) await masterVideoAudio(withMusic, signal)
    lap('mastered')

    await replaceAsset(row.videoAssetId, withMusic, (id) => shortsRepo.updateShort(shortId, { videoAssetId: id }))
    await replaceAsset(row.voiceOnlyAssetId, voiceOnly, (id) => shortsRepo.updateShort(shortId, { voiceOnlyAssetId: id }))
    shortsRepo.updateShort(shortId, { status: 'rendered', renderKey: key, error: null })
    lap(`rendered, ${timeline.durationSeconds.toFixed(1)} s`)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.warn(`${tag}: failed:`, err)
    shortsRepo.updateShort(shortId, { status: 'failed', error: message })
    throw err
  } finally {
    for (const p of temps) await fsp.rm(p, { force: true }).catch(() => {})
  }
}
