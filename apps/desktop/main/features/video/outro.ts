import { config } from '~/core/config'
import { LLMService } from '~/shared/llm/llmService'
import { buildOutroPrompt, OutroSchema } from './prompts/outro'

export interface GenerateOutroInput {
  closingLine: string
  hasPreviousRanges: boolean
  /** The creator's saved direction for this range's line. Empty = none. */
  direction?: string
  signal?: AbortSignal
}

/**
 * One call (the narration slot's model) producing the short end-credits pivot line — see
 * prompts/outro.ts for the shape. Sampling is fixed, not derived from the
 * series' narratorMode/getNarrationSampling: the outro voice is deliberately
 * ONE register regardless of narrator personality (see prompts/outro.ts's
 * header), so tuning generation temperature per-mode would work against the
 * exact thing the prompt is asking for — a Ghost-mode series' low, cold
 * temperature would blunt the energy this is supposed to have.
 */
export async function generateOutroText(input: GenerateOutroInput): Promise<string> {
  const llm = new LLMService({
    slot: 'general',
    temperature: 0.9,
    topP: 0.95,
    topK: 60,
    signal: input.signal,
    label: 'outro',
  })

  const prompt = buildOutroPrompt({
    closingLine: input.closingLine,
    hasPreviousRanges: input.hasPreviousRanges,
    direction: input.direction,
    language: config.narrationLanguage,
  })
  const result = await llm.generateParsed(prompt, OutroSchema)
  return result.text.trim()
}
