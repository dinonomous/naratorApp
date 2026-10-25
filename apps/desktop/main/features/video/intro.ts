import { config, thumbnailConfig } from '~/core/config'
import log from '~/core/logger'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chapterSummariesRepo from '~/shared/db/repository/chapterSummaries'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as seriesRepo from '~/shared/db/repository/series'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import { LLMService } from '~/shared/llm/llmService'
import { panelRef, parsePanelRef } from '~/features/thumbnail/prompts'
import { storySummaries } from '~/features/thumbnail/thumbnail'
import type { Chapter, Panel } from '~/shared/db/schema'
import { INTRO } from './intro.config'
import { normalizeScript, type AllowedPanels, type IntroAsk, type IntroBeat, type IntroScript, type IntroStyle } from './introScript'
import { createIntroGraph } from './introGraph'
import type { IntroOutput, PanelDetail } from './prompts/intro'

/**
 * A range's cold-open intro (plan 22): the intro graph (introGraph.ts) on the `general` slot picks a scene
 * from the range's stored panel detail and writes the script, which is saved for the creator to review.
 * Nothing is voiced or rendered here; introRender.ts does that at preview/render time. This file is the
 * wiring: the DB reads and the model the graph is handed.
 */

const hasBbox = (p: Panel) => p.bboxX1 !== null && p.bboxY1 !== null && p.bboxX2 !== null && p.bboxY2 !== null

/** The chapters a "previously" recap draws on: the last few before the range that have a story summary. */
function recapChapters(seriesSlug: string, firstChapter: number): { chapter: Chapter; summary: string }[] {
  if (firstChapter <= 1) return []
  const byNumber = new Map(chaptersRepo.listChaptersBySeries(seriesSlug).map((c) => [c.chapterNumber, c]))
  return chapterSummariesRepo
    .listLatestBySeries(seriesSlug, chapterSummariesRepo.STORY_SUMMARY, 0, firstChapter - 1)
    .filter((s) => s.text.trim() && byNumber.has(s.chapterNumber))
    .slice(-INTRO.recapChapters)
    .map((s) => ({ chapter: byNumber.get(s.chapterNumber)!, summary: s.text }))
}

/**
 * Which panels each part may show, for this range as it is NOW. Generation, the editor's save and the
 * render all check against this, so a range that lost a chapter drops that chapter's beats everywhere.
 */
export function introPanels(seriesSlug: string, chapters: Chapter[]): AllowedPanels {
  const first = Math.min(...chapters.map((c) => c.chapterNumber))
  const ids = (list: Chapter[]) =>
    new Set(
      list.flatMap((c) =>
        panelsRepo
          .listPanelsByChapter(c.id)
          .filter(hasBbox)
          .map((p) => p.id),
      ),
    )
  return { hook: ids(chapters), recap: ids(recapChapters(seriesSlug, first).map((r) => r.chapter)) }
}

/** How many of chapter one's recorded lines the overview shows, for the intro's last line to lead into. */
const OPENING_LINES = 3

/** The first narration lines a chapter's video speaks: rendered text, read/skip panels excluded. */
function openingLines(chapterId: number): string[] {
  return narrationResultsRepo
    .listLatestNarrationResultsByChapter(chapterId, DEFAULT_LANGUAGE)
    .map((n) => n.text.trim())
    .filter(Boolean)
    .slice(0, OPENING_LINES)
}

/** Vision + narration for one chapter, joined on panelIndex: the panel detail both graph calls read. */
function chapterDetails(chapter: Chapter): PanelDetail[] {
  const vision = new Map(visionResultsRepo.listLatestVisionResultsByChapter(chapter.id).map((v) => [v.panelIndex, v]))
  const narration = new Map(
    narrationResultsRepo.listLatestNarrationResultsByChapter(chapter.id, DEFAULT_LANGUAGE).map((n) => [n.panelIndex, n]),
  )
  return [...new Set([...vision.keys(), ...narration.keys()])]
    .sort((a, b) => a - b)
    .map((panelIndex) => {
      const v = vision.get(panelIndex)
      const n = narration.get(panelIndex)
      return {
        chapterNumber: chapter.chapterNumber,
        panelIndex,
        narration: n?.text.trim() ?? '',
        emotion: n?.emotion ?? 'neutral',
        scene: v?.scene?.trim() ?? '',
        continuity: v?.continuity?.trim() ?? '',
        environment: v?.environment?.trim() ?? '',
        dialogue: v?.characterDialogue?.trim() ?? '',
      }
    })
}

export interface GenerateIntroInput {
  seriesSlug: string
  /** The range's member chapters, in play order. */
  chapters: Chapter[]
  style: IntroStyle
  ask: IntroAsk
  direction: string
  signal?: AbortSignal
}

export interface GeneratedIntro {
  script: IntroScript
  /** The style actually written: `hook` when a recap was asked for but nothing before the range has a summary. */
  style: IntroStyle
}

export async function generateIntroScript(input: GenerateIntroInput): Promise<GeneratedIntro> {
  const { seriesSlug, chapters, ask, direction, signal } = input
  // Constructed before anything else so a missing slot or key fails before any work (CLAUDE.md).
  const writer = new LLMService({ slot: 'general', label: 'intro', signal })

  const first = Math.min(...chapters.map((c) => c.chapterNumber))
  const recap = input.style === 'hook_recap' ? recapChapters(seriesSlug, first) : []
  const style: IntroStyle = input.style === 'hook_recap' && recap.length > 0 ? 'hook_recap' : 'hook'
  if (style !== input.style) log.info(`[intro] no story summary before chapter ${first}; writing a hook without a recap`)

  const readable = [...chapters, ...recap.map((r) => r.chapter)]
  const refs = new Map<string, number>()
  for (const c of readable) for (const p of panelsRepo.listPanelsByChapter(c.id)) refs.set(panelRef(c.chapterNumber, p.panelIndex), p.id)

  const last = Math.max(...chapters.map((c) => c.chapterNumber))
  const summaries = new Map(
    chapterSummariesRepo
      .listLatestBySeries(seriesSlug, chapterSummariesRepo.STORY_SUMMARY, first, last)
      .map((s) => [s.chapterNumber, s.text]),
  )
  const details = new Map(readable.map((c) => [c.chapterNumber, chapterDetails(c)]))
  const allowed = introPanels(seriesSlug, chapters)
  const graph = createIntroGraph(
    {
      model: writer,
      loadSummaries: (span) => storySummaries(seriesSlug, span),
      panels: (chapterNumber) => details.get(chapterNumber) ?? [],
      check: (output) => normalizeScript(toBeats(output, refs), allowed, { style, ask }),
      logger: log,
      signal,
    },
    thumbnailConfig,
  )

  log.info(`[intro] writing a ${style} intro over chapters [${chapters.map((c) => c.chapterNumber).join(',')}] with ${writer.model}`)
  const result = await graph.run({
    chapters: chapters.map((c) => ({ id: c.id, chapterNumber: c.chapterNumber })),
    earlier: recap.map((r) => r.chapter.chapterNumber),
    brief: { style, ask, firstChapter: chapters[0].chapterNumber, direction },
    overview: {
      series: seriesRepo.getSeries(seriesSlug),
      cast: castRepo.listCastMembersBySeries(seriesSlug),
      chapters: chapters.map((c) => ({
        chapterNumber: c.chapterNumber,
        panelCount: c.panelCount,
        summary: summaries.get(c.chapterNumber) ?? '',
      })),
      earlier: recap.map((r) => ({ chapterNumber: r.chapter.chapterNumber, panelCount: r.chapter.panelCount, summary: r.summary })),
      openingLines: openingLines(chapters[0].id),
    },
  })
  log.info(`[intro] ${result.beats.length} lines; scene: ${result.scene}`)
  return { script: { version: 1, beats: result.beats }, style }
}

/** A submission's lines as beats, panel refs resolved; an unknown ref stays unresolved for normalizeScript to report. */
function toBeats(output: IntroOutput, refs: Map<string, number>): Partial<IntroBeat>[] {
  const resolve = (ref: string) => {
    const parsed = parsePanelRef(ref)
    return parsed ? refs.get(panelRef(parsed.chapterNumber, parsed.panelIndex)) : undefined
  }
  const lines = [
    ...output.hook.map((l) => ({ part: 'hook' as const, l })),
    ...(output.ask ? [{ part: 'ask' as const, l: output.ask }] : []),
    ...(output.pivot ? [{ part: 'pivot' as const, l: output.pivot }] : []),
    ...(output.recap ?? []).map((l) => ({ part: 'recap' as const, l })),
  ]
  return lines.map(({ part, l }) => ({
    part,
    panelId: resolve(l.panel),
    text: l.line,
    emotion: l.emotion as IntroBeat['emotion'],
    intensity: l.intensity,
  }))
}
