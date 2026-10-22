import fsp from 'fs/promises'
import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as chapterRangesRepo from '~/shared/db/repository/chapterRanges'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as seriesRepo from '~/shared/db/repository/series'
import { deleteAsset, resolvePath, tmpFile } from '~/shared/storage'
import { replaceAsset } from '~/shared/storage/lifecycle'
import { mediaUrlOrNull, panelUrl } from '~/shared/storage/server'
import * as panelsRepo from '~/shared/db/repository/panels'
import { renderEndCredits } from '~/features/video/videoRender'
import { rebuildFullRecapVideo } from '~/features/video/videoConcat'
import { editThumbnailImage, generateThumbnailImage } from '~/features/thumbnail/thumbnail'
import { MAX_EDIT_INSTRUCTION, thumbnailProgressKey } from '~/features/thumbnail/steps'
import { synthesizeAdHocAudio } from '~/features/tts/ttsSynth'
import { generateOutroText } from '~/features/video/outro'
import { MAX_OUTRO_DIRECTION } from '~/features/video/prompts/outro'
import { generateIntroScript, introPanels } from '~/features/video/intro'
import { INTRO } from '~/features/video/intro.config'
import { ensureIntroVideo, introCues } from '~/features/video/introRender'
import { normalizeScript, parseIntroScript, INTRO_PARTS } from '~/features/video/introScript'
import { EMOTIONS } from '~/features/narration/pacing.config'
import { offsetCues, type SubtitleCue } from '~/features/video/srt'
import { chapterSubtitleCues, saveSrtFile } from '~/features/video/subtitles'
import { probeDuration } from '~/shared/media/ffmpeg'
import { withUsageScope } from '~/shared/llm/usageTracker'
import type { Chapter, ChapterRange } from '~/shared/db/schema'

function requireChapterRange(id: number): ChapterRange {
  const range = chapterRangesRepo.getChapterRange(id)
  if (!range) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter range: ${id}` })
  return range
}

/** Ordered member chapters for a range, in the video's play order. */
function memberChapters(range: ChapterRange): Chapter[] {
  const ids: number[] = JSON.parse(range.chapterIdsJson)
  const byId = new Map(chaptersRepo.listChaptersByIds(ids).map((c) => [c.id, c]))
  return ids.map((id) => {
    const chapter = byId.get(id)
    if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `Chapter ${id} in this range no longer exists` })
    return chapter
  })
}

/** Last panel with actual narration in a chapter, read/skip panels excluded — what the viewer last heard. */
function lastNonEmptyNarration(chapterId: number): string | null {
  const results = narrationResultsRepo.listLatestNarrationResultsByChapter(chapterId)
  for (let i = results.length - 1; i >= 0; i--) {
    const text = results[i].text.trim()
    if (text) return text
  }
  return null
}

function suggestLabel(chapters: Chapter[]): string {
  if (chapters.length === 0) return ''
  const numbers = chapters.map((c) => c.chapterNumber)
  const min = Math.min(...numbers)
  const max = Math.max(...numbers)
  return min === max ? `Chapter ${min}` : `Chapters ${min}-${max}`
}

/** The saved intro beats with what the card shows for each: the panel image and its chapter. */
function introBeatsForUi(range: ChapterRange) {
  return parseIntroScript(range.introScript).beats.flatMap((beat) => {
    const panel = panelsRepo.getPanel(beat.panelId)
    if (!panel) return []
    const chapterNumber = chaptersRepo.getChapter(panel.chapterId)?.chapterNumber ?? null
    return [{ ...beat, panelUrl: panelUrl(panel, { framed: true }), chapterNumber }]
  })
}

const withUrl = (range: ChapterRange) => {
  const chapters = memberChapters(range)
  return {
    ...range,
    videoUrl: mediaUrlOrNull(range.videoAssetId),
    thumbnailUrl: mediaUrlOrNull(range.thumbnailAssetId),
    introUrl: range.introKey ? mediaUrlOrNull(range.introAssetId) : null,
    introBeats: introBeatsForUi(range),
    chapterNumbers: chapters.map((c) => c.chapterNumber),
  }
}

const IntroBeatInput = z.object({
  part: z.enum(INTRO_PARTS),
  panelId: z.number(),
  text: z.string().max(400),
  emotion: z.enum(EMOTIONS),
  intensity: z.number().min(0).max(1),
})

/** "PT N" from this range's 1-indexed position among its series' ranges, oldest first. */
function suggestPartLabel(range: ChapterRange): string {
  const siblings = chapterRangesRepo.listChapterRangesBySeries(range.seriesSlug).sort((a, b) => a.id - b.id)
  const idx = siblings.findIndex((r) => r.id === range.id)
  return `PT ${idx + 1}`
}

export const chapterRangesRouter = router({
  list: publicProcedure.input(z.string()).query(({ input }) => chapterRangesRepo.listChapterRangesBySeries(input).map(withUrl)),

  // Every member chapter must already have a rendered video — a range is a
  // concat of existing chapter videos, not its own render from panels.
  create: publicProcedure
    .input(z.object({ seriesSlug: z.string(), chapterIds: z.array(z.number()).min(1), label: z.string().optional() }))
    .mutation(({ input }) => {
      const chapters = input.chapterIds.map((id) => {
        const chapter = chaptersRepo.getChapter(id)
        if (!chapter || chapter.seriesSlug !== input.seriesSlug) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: `Chapter ${id} is not part of ${input.seriesSlug}` })
        }
        if (!chapter.videoAssetId) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `Chapter ${chapter.chapterNumber} has no rendered video yet — run its pipeline first.`,
          })
        }
        return chapter
      })
      const range = chapterRangesRepo.insertChapterRange({
        seriesSlug: input.seriesSlug,
        label: input.label?.trim() || suggestLabel(chapters),
        chapterIdsJson: JSON.stringify(input.chapterIds),
      })
      return withUrl(range)
    }),

  // One Gemini call for the end-credits pivot line — "previous ones already
  // up" is true when this series has another range that's actually been
  // rendered before (a sibling that's merely been created but never rendered
  // doesn't count as "available" to a viewer). Text lands in `outroText` for
  // the user to review/edit before it's ever spoken or baked into a render —
  // same principle as narration editing everywhere else in this app.
  generateOutro: publicProcedure
    .input(
      z.object({
        id: z.number(),
        // The creator's direction. Given = saved on the range first, so
        // "Write another" reuses it; omitted = the saved one. Same contract as
        // generateThumbnail's userPrompt.
        direction: z.string().max(MAX_OUTRO_DIRECTION).optional(),
      }),
    )
    .mutation(async ({ input: { id: rangeId, direction } }) => {
      if (direction !== undefined) chapterRangesRepo.updateChapterRange(rangeId, { outroPrompt: direction.trim() })
      const range = requireChapterRange(rangeId)
      const chapters = memberChapters(range)
      const lastChapter = chapters[chapters.length - 1]
      const closingLine = lastChapter ? lastNonEmptyNarration(lastChapter.id) : null
      if (!closingLine) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Chapter ${lastChapter?.chapterNumber ?? '?'} has no narration to pivot from yet.`,
        })
      }
      const hasPreviousRanges = chapterRangesRepo
        .listChapterRangesBySeries(range.seriesSlug)
        .some((r) => r.id !== rangeId && r.status === 'complete')

      console.log(`[chapterRanges] generateOutro #${rangeId}: calling Gemini (hasPreviousRanges=${hasPreviousRanges})`)
      const text = await withUsageScope({ seriesSlug: range.seriesSlug, stage: 'outro' }, () =>
        generateOutroText({ closingLine, hasPreviousRanges, direction: range.outroPrompt }),
      )
      console.log(`[chapterRanges] generateOutro #${rangeId}: done (${text.length} chars)`)
      return withUrl(chapterRangesRepo.updateChapterRange(rangeId, { outroText: text })!)
    }),

  // One `general`-slot call writes the cold-open script (features/video/intro.ts). Given style/ask/direction
  // are saved first, like generateOutro's direction. The script is saved for review; nothing is voiced yet.
  generateIntro: publicProcedure
    .input(
      z.object({
        id: z.number(),
        style: z.enum(['hook', 'hook_recap']).optional(),
        ask: z.enum(['none', 'subscribe', 'comment']).optional(),
        direction: z.string().max(INTRO.maxDirection).optional(),
      }),
    )
    .mutation(async ({ input: { id, style, ask, direction } }) => {
      chapterRangesRepo.updateChapterRange(id, {
        ...(style && { introStyle: style }),
        ...(ask && { introAsk: ask }),
        ...(direction !== undefined && { introPrompt: direction.trim() }),
      })
      const range = requireChapterRange(id)
      const generated = await withUsageScope({ seriesSlug: range.seriesSlug, stage: 'intro' }, () =>
        generateIntroScript({
          seriesSlug: range.seriesSlug,
          chapters: memberChapters(range),
          style: range.introStyle,
          ask: range.introAsk,
          direction: range.introPrompt,
        }),
      )
      return withUrl(
        chapterRangesRepo.updateChapterRange(id, {
          introScript: JSON.stringify(generated.script),
          introStyle: generated.style,
          introEnabled: true,
        })!,
      )
    }),

  // Renders only the intro (cached on intro_key, so the range render reuses it) for the card's player.
  previewIntro: publicProcedure.input(z.number()).mutation(async ({ input: id }) => {
    const range = requireChapterRange(id)
    const intro = await ensureIntroVideo(range, introPanels(range.seriesSlug, memberChapters(range)))
    if (!intro) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `The intro needs at least ${INTRO.beats.hook.min} hook lines on panels in this range, and its rewind line.`,
      })
    }
    return withUrl(requireChapterRange(id))
  }),

  // Concats the member chapters' existing videos into this range's own video,
  // then — only when both this range has an outro line AND the series has an
  // end-credits background configured — appends a synthesized end-credits
  // segment after them. Either piece missing just means a plain range video,
  // not an error: outro/end-credits are additive, not required.
  //
  // Re-runnable: editing membership or the outro text, then rendering again,
  // just replaces the old asset — same replace-not-append rule as
  // chapter/full-recap video.
  render: publicProcedure.input(z.number()).mutation(async ({ input: rangeId }) => {
    const range = requireChapterRange(rangeId)
    const chapters = memberChapters(range)
    const paths = chapters.map((c) => {
      const p = resolvePath(c.videoAssetId!)
      if (!p) throw new TRPCError({ code: 'NOT_FOUND', message: `Video file missing for chapter ${c.chapterNumber}` })
      return p
    })
    console.log(
      `[chapterRanges] render #${rangeId} (${range.label || 'untitled'}): ${chapters.length} chapters ` +
        `[${chapters.map((c) => c.chapterNumber).join(',')}]`,
    )

    const series = seriesRepo.getSeries(range.seriesSlug)
    const cleanup: string[] = []

    chapterRangesRepo.updateChapterRange(rangeId, { status: 'rendering' })
    const tmpPath = tmpFile('.mp4')
    let introKey = ''
    try {
      // The intro is additive like the outro: no usable hook left (the range lost its chapters) = no intro.
      if (range.introEnabled) {
        const intro = await ensureIntroVideo(range, introPanels(range.seriesSlug, chapters))
        if (intro) {
          paths.unshift(intro.path)
          introKey = intro.key
        } else {
          console.warn(`[chapterRanges] render #${rangeId}: intro enabled but no usable hook lines; rendering without it`)
        }
      }
      if (range.outroText?.trim() && series?.endCreditsAssetId) {
        const backgroundPath = resolvePath(series.endCreditsAssetId)
        if (backgroundPath) {
          console.log(`[chapterRanges] render #${rangeId}: synthesizing outro audio (${range.outroText.length} chars)`)
          // 'hype' at high intensity, not 'warmth': the outro is meant to snap the
          // viewer out of the recap's pace, not extend it — see prompts/outro.ts.
          const narration = await synthesizeAdHocAudio(range.outroText.trim(), 'hype', 0.7, { seriesSlug: range.seriesSlug })
          cleanup.push(narration.path)
          console.log(
            `[chapterRanges] render #${rangeId}: outro audio ready (${narration.durationSeconds.toFixed(1)}s), building end-credits clip`,
          )
          const creditsPath = tmpFile('.mp4')
          cleanup.push(creditsPath)
          await renderEndCredits(backgroundPath, narration.path, creditsPath)
          paths.push(creditsPath)
          console.log(`[chapterRanges] render #${rangeId}: end-credits clip ready`)
        }
      } else {
        console.log(`[chapterRanges] render #${rangeId}: no outro/end-credits configured, plain range video`)
      }

      console.log(
        `[chapterRanges] render #${rangeId}: concatenating ${paths.length} clip(s) — video is stream-copied ` +
          `and only audio re-encoded when every input shares one video format (measured: 29 min in 27 s)`,
      )
      await rebuildFullRecapVideo(paths, tmpPath)
      console.log(`[chapterRanges] render #${rangeId}: concat done, saving asset`)
      await replaceAsset(range.videoAssetId, tmpPath, (newAssetId) => {
        chapterRangesRepo.updateChapterRange(rangeId, { videoAssetId: newAssetId, status: 'complete', videoIntroKey: introKey })
      })
      console.log(`[chapterRanges] render #${rangeId}: complete`)
    } catch (err) {
      console.warn(`[chapterRanges] render #${rangeId}: failed:`, err)
      chapterRangesRepo.updateChapterRange(rangeId, { status: 'failed' })
      throw err
    } finally {
      await fsp.rm(tmpPath, { force: true }).catch(() => {})
      for (const p of cleanup) await fsp.rm(p, { force: true }).catch(() => {})
    }
    return withUrl(requireChapterRange(rangeId))
  }),

  // A fresh AI image for THIS range alone: its own narration decides the hook,
  // its own panels are the art reference, and `label` is baked into the image
  // in bold by the image model (main/features/thumbnail/thumbnail.ts). It used
  // to stamp a "PT N" badge on a copy of the series thumbnail, so every range
  // of a series shipped the same picture — and the button was dead until a
  // series thumbnail existed, which it no longer depends on.
  //
  // ~30s and three model calls per press, so this stays an explicit button.
  generateThumbnail: publicProcedure
    .input(
      z.object({
        id: z.number(),
        label: z.string().optional(),
        // The creator's direction. Given = saved on the range first, so
        // Regenerate reuses it; omitted = the saved one.
        userPrompt: z.string().max(1000).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      if (input.userPrompt !== undefined) {
        chapterRangesRepo.updateChapterRange(input.id, { thumbnailPrompt: input.userPrompt.trim() })
      }
      const range = requireChapterRange(input.id)
      const chapters = memberChapters(range)
      // range.label ("Chapters 13-18") outranks partLabel: partLabel is a
      // leftover from the deleted corner-badge feature and still holds "PT 3"
      // on older ranges. A two-character badge was fine stamped in a corner;
      // as the headline drawn INTO the image it tells a viewer nothing.
      const label = (input.label ?? range.label ?? range.partLabel ?? suggestPartLabel(range)).trim()

      console.log(`[chapterRanges] generateThumbnail #${input.id}: "${label}" over ${chapters.length} chapter(s)`)
      const result = await generateThumbnailImage({
        seriesSlug: range.seriesSlug,
        chapterIds: chapters.map((c) => c.id),
        titleText: label,
        userPrompt: range.thumbnailPrompt,
        progressKey: thumbnailProgressKey.range(range.id),
      })

      const tmpPath = tmpFile('.png')
      await fsp.writeFile(tmpPath, result.bytes)
      try {
        await replaceAsset(range.thumbnailAssetId, tmpPath, (newAssetId) => {
          chapterRangesRepo.updateChapterRange(input.id, { thumbnailAssetId: newAssetId, partLabel: label })
        })
      } finally {
        await fsp.rm(tmpPath, { force: true }).catch(() => {})
      }
      return withUrl(requireChapterRange(input.id))
    }),

  /**
   * A base image the creator brings themselves, in place of a generated one.
   * Stored as `import`, so removing it from the range never deletes a file the
   * user chose (shared/storage: assets.origin).
   */
  setThumbnail: publicProcedure.input(z.object({ id: z.number(), filePath: z.string() })).mutation(async ({ input }) => {
    const range = requireChapterRange(input.id)
    await replaceAsset(
      range.thumbnailAssetId,
      input.filePath,
      (newAssetId) => chapterRangesRepo.updateChapterRange(input.id, { thumbnailAssetId: newAssetId }),
      'import',
    )
    return withUrl(requireChapterRange(input.id))
  }),

  /**
   * Changes the image this range already has — uploaded or generated — from a
   * plain instruction. One image call, no hook pick: see
   * features/thumbnail/thumbnail.ts::editThumbnailImage. The instruction is NOT
   * saved over `thumbnailPrompt`: that is the direction a generate reads, and an
   * edit ("make the sky red") is not a brief for a new picture.
   */
  editThumbnail: publicProcedure
    .input(z.object({ id: z.number(), instruction: z.string().trim().min(1).max(MAX_EDIT_INSTRUCTION) }))
    .mutation(async ({ input }) => {
      const range = requireChapterRange(input.id)
      if (!range.thumbnailAssetId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'There is no image to edit yet — generate one or upload one first.',
        })
      }
      const bytes = await editThumbnailImage({
        seriesSlug: range.seriesSlug,
        baseAssetId: range.thumbnailAssetId,
        instruction: input.instruction,
        progressKey: thumbnailProgressKey.range(range.id),
      })
      const tmpPath = tmpFile('.png')
      await fsp.writeFile(tmpPath, bytes)
      try {
        await replaceAsset(range.thumbnailAssetId, tmpPath, (newAssetId) =>
          chapterRangesRepo.updateChapterRange(input.id, { thumbnailAssetId: newAssetId }),
        )
      } finally {
        await fsp.rm(tmpPath, { force: true }).catch(() => {})
      }
      return withUrl(requireChapterRange(input.id))
    }),

  // YouTube subtitles for this range's video: each member chapter's cues, in
  // order, shifted by the chapters before it — by their MEASURED video
  // lengths, which is what the concat actually lays end to end. The
  // end-credits line gets a cue only when the rendered video really carries a
  // segment after the chapters (the outro may have been set after the render).
  saveSrt: publicProcedure.input(z.number()).mutation(async ({ input: rangeId }) => {
    const range = requireChapterRange(rangeId)
    const cues: SubtitleCue[] = []
    let offset = 0
    if (range.videoIntroKey) {
      if (range.videoIntroKey !== range.introKey) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'The intro changed after this video was rendered. Render the range again, then save its subtitles.',
        })
      }
      const intro = introCues(range)
      cues.push(...intro)
      const introPath = range.introAssetId ? resolvePath(range.introAssetId) : null
      offset = (introPath ? await probeDuration(introPath) : null) ?? intro[intro.length - 1]?.end ?? 0
    }
    for (const chapter of memberChapters(range)) {
      const timed = await chapterSubtitleCues(chapter.id)
      cues.push(...offsetCues(timed.cues, offset))
      offset += timed.seconds
    }

    const videoPath = range.videoAssetId ? resolvePath(range.videoAssetId) : null
    const total = videoPath ? await probeDuration(videoPath) : null
    const outro = range.outroText?.trim()
    if (outro && total !== null && total - offset > 1) cues.push({ start: offset, end: total, text: outro })

    const name = (range.label || `${range.seriesSlug}-range-${range.id}`).trim().replace(/\s+/g, '-')
    return saveSrtFile(name, cues)
  }),

  update: publicProcedure
    .input(
      z.object({
        id: z.number(),
        label: z.string().optional(),
        outroText: z.string().optional(),
        partLabel: z.string().optional(),
        introEnabled: z.boolean().optional(),
        introStyle: z.enum(['hook', 'hook_recap']).optional(),
        introAsk: z.enum(['none', 'subscribe', 'comment']).optional(),
        // The creator's edited lines. Checked against the range as it is now; a line that would be dropped
        // is refused with the reason, never removed silently.
        introBeats: z.array(IntroBeatInput).optional(),
      }),
    )
    .mutation(({ input: { id, introBeats, ...values } }) => {
      let introScript: string | undefined
      if (introBeats) {
        const range = requireChapterRange(id)
        const allowed = introPanels(range.seriesSlug, memberChapters(range))
        const style = values.introStyle ?? range.introStyle
        const ask = values.introAsk ?? range.introAsk
        const { beats, problems } = normalizeScript(introBeats, allowed, { style, ask })
        if (problems.length > 0) throw new TRPCError({ code: 'BAD_REQUEST', message: problems.join('; ') })
        introScript = JSON.stringify({ version: 1, beats })
      }
      return withUrl(chapterRangesRepo.updateChapterRange(id, { ...values, ...(introScript && { introScript }) })!)
    }),

  remove: publicProcedure.input(z.number()).mutation(async ({ input: id }) => {
    const range = requireChapterRange(id)
    chapterRangesRepo.deleteChapterRange(id)
    if (range.videoAssetId) await deleteAsset(range.videoAssetId)
    if (range.thumbnailAssetId) await deleteAsset(range.thumbnailAssetId)
    if (range.introAssetId) await deleteAsset(range.introAssetId)
    return true
  }),
})
