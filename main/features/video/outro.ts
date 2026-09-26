import { config } from '~/core/config'
import { LLMService, type ThinkingLevel } from '~/shared/llm/llmService'
import { buildOutroPrompt, OutroSchema } from './prompts/outro'

const VALID_THINKING_LEVELS = new Set(['low', 'medium', 'high'])
function resolveThinkingLevel(raw: string): ThinkingLevel | undefined {
  return VALID_THINKING_LEVELS.has(raw) ? (raw as ThinkingLevel) : undefined
}

export interface GenerateOutroInput {
  closingLine: string
  hasPreviousRanges: boolean
  signal?: AbortSignal
}

/**
 * One Gemini call producing the short end-credits pivot line — see
 * prompts/outro.ts for the shape. Sampling is fixed, not derived from the
 * series' narratorMode/getNarrationSampling: the outro voice is deliberately
 * ONE register regardless of narrator personality (see prompts/outro.ts's
 * header), so tuning generation temperature per-mode would work against the
 * exact thing the prompt is asking for — a Ghost-mode series' low, cold
 * temperature would blunt the energy this is supposed to have.
 */
export async function generateOutroText(input: GenerateOutroInput): Promise<string> {
  const llm = new LLMService({
    model: config.geminiNarrationModel,
    temperature: 0.9,
    topP: 0.95,
    topK: 60,
    thinkingLevel: resolveThinkingLevel(config.geminiNarrationThinkingLevel),
    signal: input.signal,
    label: 'outro',
  })

  const prompt = buildOutroPrompt({
    closingLine: input.closingLine,
    hasPreviousRanges: input.hasPreviousRanges,
    language: config.narrationLanguage,
  })
  const result = await llm.generateParsed(prompt, OutroSchema)
  return result.text.trim()
}
