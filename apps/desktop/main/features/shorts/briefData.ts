import * as castRepo from '~/shared/db/repository/castMembers'
import * as chapterSummariesRepo from '~/shared/db/repository/chapterSummaries'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as seriesRepo from '~/shared/db/repository/series'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import { effectiveTrim } from '~/shared/media/panelImage'
import { firstSentence } from '~/features/narration/memory/context'
import { chapterGroupNames } from '~/features/narration/generation/narration'
import { renderBareTags } from '~/features/narration/tags'
import { threadsAsOf } from '~/features/narration/memory/storyMemory'
import { chapterClipPlan } from '~/features/video/chapterPlan'
import { clipWords, formatChaptersPart, formatSeriesPart, type BriefPanel } from './brief'
import type { ShortContext } from './script'
import { SHORTS } from './shorts.config'

/**
 * The brief's rows (plan 32 S7): story memory lines + threads + cast for the series part, and for a chosen
 * chapter every panel that became a clip in the long video with its stored scene, frame ratio and named faces.
 * Formatting is brief.ts. The app's writer (generate.ts) and the MCP tools (S8) both open one of these.
 */
export function openBrief(seriesSlug: string) {
  const all = chaptersRepo.listChaptersBySeries(seriesSlug).sort((a, b) => a.chapterNumber - b.chapterNumber)
  const narrated = all.filter((c) => narrationResultsRepo.listLatestNarrationResultsByChapter(c.id, DEFAULT_LANGUAGE).length > 0)
  const byNumber = new Map(narrated.map((c) => [c.chapterNumber, c]))
  const title = seriesRepo.getSeries(seriesSlug)?.title ?? ''

  const seriesPart = (direction: string): string => {
    const last = narrated.at(-1)?.chapterNumber ?? 0
    const read = (type: string) =>
      new Map(chapterSummariesRepo.listLatestBySeries(seriesSlug, type, 0, last).map((r) => [r.chapterNumber, r.text]))
    const lines = read(chapterSummariesRepo.STORY_LINE)
    const summaries = read(chapterSummariesRepo.STORY_SUMMARY)
    return formatSeriesPart({
      cast: castRepo.listCastMembersBySeries(seriesSlug).map((m) => m.name),
      direction,
      threads: threadsAsOf(seriesSlug, last + 1),
      chapters: narrated.map((c) => ({
        chapterNumber: c.chapterNumber,
        line: lines.get(c.chapterNumber) || firstSentence(summaries.get(c.chapterNumber) ?? '') || '(no summary)',
      })),
      maxDirection: SHORTS.writer.maxDirection,
    })
  }

  const chapterPanels = (n: number): BriefPanel[] => {
    const chapter = byNumber.get(n)
    if (!chapter) return []
    const { plan, narration } = chapterClipPlan(chapter.id)
    const clip = new Set(plan.clips.map((c) => c.panelId))
    const panels = panelsRepo.listPanelsByChapter(chapter.id).filter((p) => clip.has(p.id) && !p.textOnly)
    const vision = new Map(visionResultsRepo.listLatestVisionResultsByChapter(chapter.id).map((v) => [v.panelIndex, v.scene?.trim() ?? '']))
    const names = chapterGroupNames(chapter.id)
    const faces = panelFacesRepo.listByPanelIds(panels.map((p) => p.id))
    return panels.map((p) => {
      const box = effectiveTrim(p) ?? ([p.bboxX1, p.bboxY1, p.bboxX2, p.bboxY2] as number[])
      const [x1, y1, x2, y2] = box
      return {
        id: p.id,
        ratio: y2 > y1 ? (x2 - x1) / (y2 - y1) : null,
        faces: [...new Set((faces.get(p.id) ?? []).map((f) => f.name).filter((n): n is string => !!n))],
        scene: clipWords(renderBareTags(vision.get(p.panelIndex) || narration.get(p.id)?.text || '', names), SHORTS.writer.sceneWords),
        narration: clipWords(firstSentence(narration.get(p.id)?.text ?? ''), SHORTS.writer.narrationWords),
      }
    })
  }

  return {
    title,
    /** Chapter numbers with narration: what a short may draw on. */
    narrated: narrated.map((c) => c.chapterNumber),
    seriesPart,
    chaptersPart: (chapters: number[]) => formatChaptersPart(chapters.map((n) => ({ chapterNumber: n, panels: chapterPanels(n) }))),
    /** What normalizeShortScript checks against. */
    context: (chapters: number[]): ShortContext => ({ panels: panelsRepo.listPanelContext(seriesSlug, chapters), seriesTitle: title }),
  }
}
