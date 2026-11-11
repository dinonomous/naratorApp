import fsp from 'fs/promises'
import { createHash } from 'node:crypto'
import { performanceProfile } from '~/shared/settings/performance'
import * as chapterRangesRepo from '~/shared/db/repository/chapterRanges'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as seriesRepo from '~/shared/db/repository/series'
import { effectiveTrim } from '~/shared/media/panelImage'
import { resolvePath, tmpFile } from '~/shared/storage'
import { replaceAsset } from '~/shared/storage/lifecycle'
import { cleanKey, cleanedPanelRawWithStatus } from '~/features/cleaning/clean'
import { synthesizeAdHocAudio } from '~/features/tts/ttsSynth'
import { profileKey } from '~/features/tts/voiceProfile'
import { voiceProfileFor } from '~/features/tts/voiceSettings'
import type { ChapterRange } from '~/shared/db/schema'
import { emotionForKenBurns } from './clipPlan'
import { INTRO } from './intro.config'
import { isCompleteIntro, introEffect, normalizeScript, parseIntroScript, type AllowedPanels, type IntroBeat } from './introScript'
import { buildScene } from './scene'
import type { SubtitleCue } from './srt'
import { ffmpegConcat } from './videoConcat'
import { masterVideoAudio, renderPanelClip } from './videoRender'
import { watermarkKey } from './watermark'
import { appWatermark, prepareWatermark } from './watermarkRender'

/**
 * Renders a range's intro script into its own video asset (plan 22), the one both the preview and the range
 * render play. Each beat is a chapter-style clip: voiced line, cleaned panel, scene motion, watermark. So an
 * intro clip cannot look different from the chapter clips that follow it.
 *
 * Cached on `intro_key`: everything that changes the pixels or the voice is in it, and a matching asset is
 * reused instead of re-voicing and re-rendering every beat.
 */

/** The beats that can render for the range as it is now. Beats whose panel no longer qualifies are dropped. */
function renderableBeats(range: ChapterRange, allowed: AllowedPanels): IntroBeat[] {
  const { beats, problems } = normalizeScript(parseIntroScript(range.introScript).beats, allowed, {
    style: range.introStyle,
    ask: range.introAsk,
  })
  for (const p of problems) console.warn(`[intro] range #${range.id}: ${p}`)
  return beats
}

function introKey(range: ChapterRange, beats: IntroBeat[]): string {
  const series = seriesRepo.getSeries(range.seriesSlug)
  const panels = beats.map((b) => {
    const p = panelsRepo.getPanel(b.panelId)
    return p && [p.bboxX1, p.bboxY1, p.bboxX2, p.bboxY2, effectiveTrim(p), cleanKey(p, series)]
  })
  const material = JSON.stringify({
    v: 1,
    beats,
    panels,
    voice: profileKey(voiceProfileFor(range.seriesSlug)),
    mark: watermarkKey(appWatermark()),
    pad: INTRO.beatPadSeconds,
  })
  return createHash('sha256').update(material).digest('hex').slice(0, 16)
}

export interface IntroVideo {
  path: string
  key: string
}

/**
 * The range's rendered intro, rendering it first when the cached one is missing or stale. Null when the
 * script has no usable hook any more (never an error: like the outro, an intro is additive).
 */
export async function ensureIntroVideo(range: ChapterRange, allowed: AllowedPanels, signal?: AbortSignal): Promise<IntroVideo | null> {
  const beats = renderableBeats(range, allowed)
  if (!isCompleteIntro(beats)) return null

  const key = introKey(range, beats)
  const cached = range.introKey === key && range.introAssetId ? resolvePath(range.introAssetId) : null
  if (cached) return { path: cached, key }

  console.log(`[intro] range #${range.id}: rendering ${beats.length} beats`)
  const watermark = await prepareWatermark(appWatermark())
  const clips: string[] = []
  const audio: string[] = []
  const out = tmpFile('.mp4')
  try {
    // Voiced one at a time: local TTS already saturates the CPU (video.ts measured it), and it keeps
    // Stop responsive. The clips then render in parallel like a chapter's.
    const voiced: { beat: IntroBeat; path: string; seconds: number }[] = []
    for (const beat of beats) {
      signal?.throwIfAborted()
      const a = await synthesizeAdHocAudio(beat.text, beat.emotion, beat.intensity, { seriesSlug: range.seriesSlug, signal })
      audio.push(a.path)
      voiced.push({ beat, path: a.path, seconds: a.durationSeconds })
    }

    const indexInPart = beats.map((b, i) => beats.slice(0, i).filter((o) => o.part === b.part).length)
    const cues: SubtitleCue[] = []
    let t = 0
    for (const [i, v] of voiced.entries()) {
      const duration = INTRO.beatPadSeconds + v.seconds
      cues.push({ start: t + INTRO.beatPadSeconds, end: t + duration, text: v.beat.text })
      t += duration
      clips[i] = tmpFile('.mp4')
    }

    const batch = performanceProfile().ffmpegSlots
    for (let start = 0; start < voiced.length; start += batch) {
      await Promise.all(
        voiced.slice(start, start + batch).map(async (v, k) => {
          const i = start + k
          const panel = panelsRepo.getPanel(v.beat.panelId)
          const image = panel ? (await cleanedPanelRawWithStatus(panel)).image : null
          if (!image) throw new Error(`Intro line "${v.beat.text}": its panel could not be cropped`)
          await renderPanelClip({
            image,
            scene: buildScene(image.width, image.height, {
              duration: INTRO.beatPadSeconds + v.seconds,
              emotion: emotionForKenBurns(v.beat.emotion),
              direction: i % 2 === 0 ? 'left-right' : 'right-left',
              zoomDirection: 'in',
              // Hard cuts: the cadence is the point of a hook.
              crossfadeDur: 0,
              effect: introEffect(v.beat.part, indexInPart[i]),
            }),
            audioPath: v.path,
            audioDurationSeconds: v.seconds,
            pause: INTRO.beatPadSeconds,
            audioFadeInS: 0,
            audioFadeOutS: i === voiced.length - 1 ? 0.08 : 0,
            outputPath: clips[i],
            watermark,
            signal,
          })
        }),
      )
    }

    await ffmpegConcat(clips, out, signal)
    await masterVideoAudio(out, signal)
    let assetId = ''
    await replaceAsset(range.introAssetId, out, (newAssetId) => {
      assetId = newAssetId
      chapterRangesRepo.updateChapterRange(range.id, { introAssetId: newAssetId, introKey: key, introCues: JSON.stringify(cues) })
    })
    console.log(`[intro] range #${range.id}: ${t.toFixed(1)} s intro ready`)
    return { path: resolvePath(assetId)!, key }
  } finally {
    for (const p of [...clips, ...audio, out]) if (p) await fsp.rm(p, { force: true }).catch(() => {})
    if (watermark) await fsp.rm(watermark.path, { force: true }).catch(() => {})
  }
}

/** The stored cues of the rendered intro; [] when there are none or the row is unreadable. */
export function introCues(range: ChapterRange): SubtitleCue[] {
  try {
    const cues = JSON.parse(range.introCues ?? '[]')
    return Array.isArray(cues) ? cues : []
  } catch {
    return []
  }
}
