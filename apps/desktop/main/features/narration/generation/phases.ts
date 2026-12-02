import type { InteropZodType } from '@langchain/core/utils/types'
import { cleanNarrationText } from '../prompts/common'
import { buildTagPrompt, joinSegments, splitIntoSegments, TagBatchSchema, type NarrationPanelFacts } from '../prompts/narration'
import { repetitionProblem } from './repeatedNames'

interface NarrationLLM {
  generate(prompt: string, options?: { system?: string }): Promise<string>
  generateParsed<T extends Record<string, unknown>>(prompt: string, schema: InteropZodType<T>, options?: { system?: string }): Promise<T>
}

export interface NarrativeChunk {
  panelId: number
  narration: string
  emotion: string
  intensity: number
}

export interface TagInput {
  narratedText: string
  expectedIds: number[]
  panelFacts: NarrationPanelFacts[]
}

const TAG_ATTEMPTS = 2

/** Every expected panel decided once; non-empty ranges cover segments 1..n exactly once, in panel order. */
export function validateAttribution(
  tags: ReturnType<typeof TagBatchSchema.parse>['chunks'],
  segments: string[],
  expectedIds: number[],
): NarrativeChunk[] {
  const expected = new Set(expectedIds)
  const seen = new Set<number>()
  const chunks: NarrativeChunk[] = []
  let next = 1
  for (const tag of [...tags].sort((a, b) => a.panel_id - b.panel_id)) {
    if (!expected.has(tag.panel_id) || seen.has(tag.panel_id)) {
      throw new Error(`Invalid attribution: unknown or duplicate panel ${tag.panel_id}.`)
    }
    seen.add(tag.panel_id)
    if (tag.from === 0 && tag.to === 0) continue
    if (tag.from !== next || tag.to < tag.from || tag.to > segments.length) {
      throw new Error(`Invalid attribution for panel ${tag.panel_id}: expected segment ${next}, received ${tag.from}–${tag.to}.`)
    }
    next = tag.to + 1
    chunks.push({
      panelId: tag.panel_id,
      narration: joinSegments(segments, tag.from, tag.to),
      emotion: tag.emotion,
      intensity: tag.intensity,
    })
  }
  if (seen.size !== expected.size || next !== segments.length + 1) {
    throw new Error('Incomplete attribution: every panel needs a decision and every segment must be assigned once.')
  }
  return chunks
}

/** The two calls are independent so attribution can overlap the next batch's prose generation. */
export function createNarrationPhases(
  llms: { narrate: NarrationLLM; tag: NarrationLLM },
  signal: AbortSignal,
  logger: { log(message: string): void } = console,
) {
  return {
    /**
     * `people` = every name that can appear in this batch. A telling that repeats a name or description where a
     * pronoun would be clear (repeatedNames.ts) is sent back ONCE with its own text and the exact problem; the
     * second answer stands either way, so a stubborn model costs one call, never the chapter.
     */
    async narrate(input: { prompt: string; system?: string; people?: string[] }): Promise<string> {
      signal.throwIfAborted()
      const ask = async (prompt: string) => {
        const text = cleanNarrationText(await llms.narrate.generate(prompt, { system: input.system }))
        signal.throwIfAborted()
        if (!text.trim()) throw new Error('Narration returned no prose for a batch with story facts.')
        return text
      }
      let text = await ask(input.prompt)
      logger.log(`[Narration Stage] narrate output:\n${text}`)
      const problem = repetitionProblem(text, input.people ?? [])
      if (problem) {
        logger.log(`[Narration Stage] repetition, revising once: ${problem}`)
        text = await ask(
          `${input.prompt}\n\n<your_telling>\n${text}\n</your_telling>\n\n` +
            `Your telling above was sent back: ${problem}\nReturn the whole telling again with only that fixed. ` +
            'Every other sentence stays as you wrote it.',
        )
        logger.log(`[Narration Stage] narrate output (revised):\n${text}`)
        const still = repetitionProblem(text, input.people ?? [])
        if (still) logger.log(`[Narration Stage] repetition left after the revision, kept: ${still}`)
      }
      return text
    },
    async tag(input: TagInput): Promise<{ chunks: NarrativeChunk[] }> {
      signal.throwIfAborted()
      const segments = splitIntoSegments(input.narratedText)
      if (!segments.length) throw new Error('Cannot attribute empty narration.')
      const { system, user } = buildTagPrompt(input.narratedText, input.panelFacts)
      // One corrected retry: a bad range otherwise fails the chapter and wastes every narrate call before it.
      let problem = ''
      for (let attempt = 1; ; attempt++) {
        const prompt = problem ? `${user}\n\nYour previous answer was rejected: ${problem} Answer again, fixing that.` : user
        const result = TagBatchSchema.parse(await llms.tag.generateParsed(prompt, TagBatchSchema, { system }))
        signal.throwIfAborted()
        try {
          const chunks = validateAttribution(result.chunks, segments, input.expectedIds)
          logger.log(`[Narration Stage] attribution:\n${chunks.map((c) => `  <${c.panelId}> ${c.narration}`).join('\n')}`)
          return { chunks }
        } catch (err) {
          if (attempt >= TAG_ATTEMPTS) throw err
          problem = err instanceof Error ? err.message : String(err)
          logger.log(`[Narration Stage] attribution rejected, retrying once: ${problem}`)
        }
      }
    },
  }
}
