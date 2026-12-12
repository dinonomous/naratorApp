import { z } from 'zod'
import log from '~/core/logger'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as summariesRepo from '~/shared/db/repository/chapterSummaries'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import { encodePanelImage } from '~/shared/llm/imageEncoding'
import { LLMService, type ContentPart } from '~/shared/llm/llmService'
import { withUsageScope } from '~/shared/llm/usageTracker'
import { panelCropCachedFile } from '~/shared/media/panelImage'
import { medianPanels } from './rule'

/**
 * Plan 37 K2: the model's say on a suspect chapter (the rule is rule.ts). A `chapterKind` request on the vision slot:
 * with an agent scope it goes to the MCP queue, otherwise to the slot's API model. Run by the series job.
 */

export const ChapterKindSchema = z.object({
  kind: z.enum(['main', 'filler']),
  confidence: z.enum(['sure', 'unsure']),
  reason: z.string(),
})

const SYSTEM =
  'You decide whether one chapter of a webtoon is part of the MAIN story or a FILLER: a side story, special episode, ' +
  'author notice, hiatus note, announcement, Q&A or extra that the main plot does not depend on. A chapter that is merely ' +
  'short, a flashback, or about minor characters is still MAIN when it moves the main story. Say "unsure" when you cannot ' +
  'tell: unsure chapters are kept as main. Answer with kind, confidence and a one-sentence reason.'

/** The first three panels and the last one are what a title card or an end note shows up in. */
const LOOK_AT = 4

/** Asks the model about the chapter, and stores the answer (never over a person's decision). Returns the stored kind. */
export async function classifyChapter(seriesSlug: string, chapterNumber: number, signal?: AbortSignal): Promise<'main' | 'filler'> {
  const chapter = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)
  if (!chapter) throw new Error(`No chapter ${chapterNumber} in ${seriesSlug}`)
  const panels = panelsRepo.listPanelsByChapter(chapter.id).sort((a, b) => a.panelIndex - b.panelIndex)
  const all = chaptersRepo.listChaptersBySeries(seriesSlug)
  const previous = all.filter((c) => c.chapterNumber < chapterNumber && c.kind === 'main').at(-1)
  const cast = previous
    ? [
        ...new Set(
          [...panelFacesRepo.listByPanelIds(panelsRepo.listPanelsByChapter(previous.id).map((p) => p.id)).values()]
            .flat()
            .map((f) => f.name),
        ),
      ]
        .filter((n): n is string => Boolean(n))
        .slice(0, 12)
    : []
  const story = summariesRepo
    .listLatestBySeries(seriesSlug, summariesRepo.STORY_LINE, 0, chapterNumber - 1, true)
    .slice(-30)
    .map((l) => `[ch${l.chapterNumber}] ${l.text}`)

  const typical = Math.round(medianPanels(all.map((c) => c.panelCount)))
  const parts: ContentPart[] = [
    {
      type: 'text',
      text: [
        `Chapter ${chapterNumber}${chapter.title ? `, titled "${chapter.title}"` : ''}: ${panels.length} panels.`,
        typical ? `The series' chapters have about ${typical} panels.` : '',
        previous ? `Main characters named in chapter ${previous.chapterNumber}: ${cast.join(', ') || 'none named yet'}.` : '',
        story.length ? `The story so far:\n${story.join('\n')}` : 'This is early in the story.',
        `The first ${Math.min(3, panels.length)} panels and the last one follow.`,
      ]
        .filter(Boolean)
        .join('\n'),
    },
  ]
  const shown = panels.length > LOOK_AT ? [...panels.slice(0, 3), panels[panels.length - 1]] : panels
  for (const panel of shown) {
    const file = await panelCropCachedFile(panel)
    const image = file && (await encodePanelImage(file, 512))
    if (!image) continue
    parts.push(
      { type: 'text', text: `--- Panel ${panel.panelIndex + 1} of ${panels.length} ---` },
      { type: 'image_url', image_url: { url: image.dataUrl } },
    )
  }

  // The scope is read when the service is built (an agent request carries it), so build inside it.
  const answer = await withUsageScope({ seriesSlug, chapterNumber, stage: 'chapterKind' }, () =>
    new LLMService({ slot: 'vision', label: 'chapterKind', signal }).generateParsedWithContent(parts, ChapterKindSchema, {
      system: SYSTEM,
    }),
  )

  // Re-read: a person may have decided while the model was answering.
  const now = chaptersRepo.getChapter(chapter.id)
  if (now?.kindSource === 'user') return now.kind
  const kind = answer.confidence === 'unsure' ? 'main' : answer.kind
  chaptersRepo.updateChapter(chapter.id, {
    kind,
    kindCheckedAt: new Date().toISOString(),
    kindUnsure: answer.confidence === 'unsure' ? `${answer.kind}? ${answer.reason}` : null,
  })
  log.info(`[chapterKind] ${seriesSlug} #${chapterNumber}: ${kind} (${answer.confidence}) ${answer.reason}`)
  return kind
}
