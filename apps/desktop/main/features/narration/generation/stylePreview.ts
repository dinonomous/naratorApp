import { narrationBatches } from './batches'
import { config } from '~/core/config'
import { LLMService } from '~/shared/llm/llmService'
import { withUsageScope } from '~/shared/llm/usageTracker'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as seriesRepo from '~/shared/db/repository/series'
import { chapterTagLookup, continuityHint, loadPanelFacts } from './narration'
import { formatPriorPanelsBlock } from '../prompts/continuity'
import { cleanNarrationText } from '../prompts/common'
import { buildNarrationPrompt, formatResolvedCastFromStore, formatSeriesContext } from '../prompts/narration'
import { getNarrationSampling, seriesNarrator, validateNarrationPerson } from '../prompts/personality'
import { renderTags } from '../tags'
import * as storyMemory from '../memory/storyMemory'

export interface StylePreviewInput {
  seriesSlug: string
  narratorMode: string
  narratorStyle: string
  narratorHouseStyle: boolean
}

/**
 * Narrates the first batch of the series' latest chapter that has vision facts, in a style that is not saved yet,
 * so a creator hears a voice before a run uses it. One narrate call (the narrate slot's model: paid or the agent
 * harness, whatever Settings names), nothing written.
 */
export async function previewNarratorStyle(input: StylePreviewInput): Promise<{ chapterNumber: number; panels: number; text: string }> {
  const series = seriesRepo.getSeries(input.seriesSlug)
  if (!series) throw new Error(`No such series: ${input.seriesSlug}`)

  const chapters = chaptersRepo.listChaptersBySeries(input.seriesSlug).sort((a, b) => b.chapterNumber - a.chapterNumber)
  for (const chapter of chapters) {
    const panels = panelsRepo.listPanelsByChapter(chapter.id)
    const { panelFacts, textOnly } = loadPanelFacts(chapter.id, panels)
    if (!panelFacts.some((pf) => pf.isMeaningful && !textOnly.has(pf.panelId))) continue
    const meaningful = narrationBatches(panelFacts, textOnly, config.narrationBatchSize)[0] ?? []
    if (!meaningful.some((pf) => !textOnly.has(pf.panelId))) continue

    const { mode, customStyle } = seriesNarrator({ ...series, ...input })
    const panelIds = new Map(panels.map((p) => [p.panelIndex, p.id]))
    const onBatch = meaningful.map((pf) => panelIds.get(pf.panelId)).filter((id): id is number => id !== undefined)
    const cards = storyMemory.characterCards(
      input.seriesSlug,
      castRepo.listCastMembersOnPanels(input.seriesSlug, onBatch),
      chapter.chapterNumber,
    )
    const { system, user } = buildNarrationPrompt(
      storyMemory.getNarrationContext(input.seriesSlug, chapter.chapterNumber),
      cards ? `## Known Characters\n${cards}` : '',
      meaningful,
      {
        wordsPerPanel: config.narrationWordsPerPanel,
        seriesContext: formatSeriesContext(series, chapter.chapterNumber),
        resolvedCastContext: formatResolvedCastFromStore(castRepo.listCastMembersBySeries(input.seriesSlug)),
        continuityHint: continuityHint(storyMemory.lastLinesBefore(input.seriesSlug, chapter.chapterNumber)),
        personalityMode: mode,
        customStyle,
        narrationPerson: validateNarrationPerson(series.narrationPerson, mode),
        isChapterOpen: meaningful[0].panelId === 1,
        priorPanelsBlock: formatPriorPanelsBlock(panelFacts, meaningful[0].panelId),
      },
    )
    const sampling = getNarrationSampling(mode)
    const llm = new LLMService({ slot: 'narrate', temperature: sampling.temperature, topP: sampling.topP, topK: sampling.topK })
    const raw = await withUsageScope({ seriesSlug: input.seriesSlug, chapterNumber: chapter.chapterNumber, stage: 'narration' }, () =>
      llm.generate(user, { system }),
    )
    const text = renderTags(cleanNarrationText(raw), chapterTagLookup(chapter.id))
    return { chapterNumber: chapter.chapterNumber, panels: meaningful.length, text }
  }
  throw new Error('No chapter of this series has vision facts yet: run vision on one first.')
}
