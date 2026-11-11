import log from '~/core/logger'
import * as shortsRepo from '~/shared/db/repository/shorts'
import { LLMService } from '~/shared/llm/llmService'
import type { Short } from '~/shared/db/schema'
import { openBrief } from './briefData'
import { createShortsGraph } from './graph'
import { parseShortScript } from './script'

/**
 * Writes (or rewrites) a short's script (plan 32 S7): the writer graph (graph.ts) over the series' stored story
 * memory and panel detail, saved on the row as a draft. A script with problems is saved too; the editor shows them.
 * A short that already names chapters (the New short form's range, or an earlier draft) keeps them. Nothing is voiced or rendered here.
 */
export async function generateShortScript(id: number, signal?: AbortSignal): Promise<{ short: Short; problems: string[]; hook: string }> {
  const short = shortsRepo.getShort(id)
  if (!short) throw new Error(`No such short: ${id}`)
  // Both models are constructed before the first paid call so a missing slot or key fails first (CLAUDE.md).
  const general = new LLMService({ slot: 'general', label: 'shorts', signal })
  const narrate = new LLMService({ slot: 'narrate', label: 'shorts', signal })

  const brief = openBrief(short.seriesSlug)
  const graph = createShortsGraph({
    general,
    narrate,
    narrated: brief.narrated,
    seriesPart: brief.seriesPart,
    chaptersPart: brief.chaptersPart,
    context: brief.context,
    logger: log,
    signal,
  })
  const result = await graph.run({ direction: short.direction, chapters: parseShortScript(short.script).chapters })
  log.info(`[shorts] short ${id}: ${result.script.sentences.length} sentences, ${result.problems.length} problem(s)`)
  const saved = shortsRepo.updateShort(id, {
    script: JSON.stringify(result.script),
    ...(short.title.trim() === '' && result.title ? { title: result.title } : {}),
  })!
  return { short: saved, problems: result.problems, hook: result.hook }
}
