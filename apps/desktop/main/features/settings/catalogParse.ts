// Relative, not `~/`: tools/checks/modelCatalog.check.ts runs this under plain node,
// where the alias does not resolve. slots.ts is import-free, so nothing else follows.
import type { ModelInfo } from '../../shared/settings/slots'

/**
 * Each provider's model list, normalized to one shape. Pure — the fetching
 * lives in modelCatalog.ts — so the parsing is pinned by a check against the
 * reply shapes observed live.
 */

interface OpenRouterModel {
  id: string
  name?: string
  context_length?: number
  architecture?: { input_modalities?: string[]; output_modalities?: string[] }
  supported_parameters?: string[]
}

/**
 * `GET /models?output_modalities=all`. The plain listing omits image models
 * (verified 2026-09-26: 458 models, no FLUX or seedream); `all` returns them
 * with their modalities, which is what the thumbnailImage slot needs.
 */
export function parseOpenRouterModels(body: unknown): ModelInfo[] {
  const data = (body as { data?: OpenRouterModel[] }).data ?? []
  return data
    .filter((m) => typeof m.id === 'string' && m.id)
    .map((m) => {
      const params = m.supported_parameters ?? []
      return {
        id: m.id,
        name: m.name || m.id,
        inputImage: m.architecture?.input_modalities?.includes('image') ?? false,
        outputImage: m.architecture?.output_modalities?.includes('image') ?? false,
        // `structured_outputs` is the flag that means enforced; `response_format`
        // alone is accepted-and-sometimes-ignored (see openrouterRouting.ts), but
        // llmService falls back to schema-in-prompt for those, so both count.
        structured: params.includes('structured_outputs') || params.includes('response_format'),
        contextLength: m.context_length || undefined,
      }
    })
}

interface GeminiModel {
  name: string
  displayName?: string
  inputTokenLimit?: number
  supportedGenerationMethods?: string[]
}

/**
 * One page of `GET /v1beta/models`. Only `generateContent` models can be
 * called by this app (embeddings, AQA and the like cannot), and the id is the
 * name without its `models/` prefix — what ChatGoogleGenerativeAI expects.
 */
export function parseGeminiModels(body: unknown): { models: ModelInfo[]; nextPageToken?: string } {
  const page = body as { models?: GeminiModel[]; nextPageToken?: string }
  const models = (page.models ?? [])
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
    .map((m) => {
      const id = m.name.replace(/^models\//, '')
      return {
        id,
        name: m.displayName || id,
        // Every generateContent Gemini model takes images, and all of them
        // enforce a response schema natively.
        inputImage: true,
        outputImage: /image/i.test(id),
        structured: true,
        contextLength: m.inputTokenLimit,
      }
    })
  return { models, nextPageToken: page.nextPageToken || undefined }
}

/** `GET /v1/models` — OpenAI list shape with ids only. Sarvam's chat models are text-only. */
export function parseSarvamModels(body: unknown): ModelInfo[] {
  const data = (body as { data?: { id?: string }[] }).data ?? []
  return data
    .filter((m): m is { id: string } => typeof m.id === 'string' && Boolean(m.id))
    .map((m) => ({ id: m.id, name: m.id, inputImage: false, outputImage: false, structured: true }))
}

interface OpenCodeModel {
  id?: string
  name?: string
  type?: string
  modalities?: { input?: string[]; output?: string[] }
  capabilities?: { structured_output?: boolean }
  limit?: { context?: number }
}

const hasImageModality = (modalities?: string[]) =>
  Array.isArray(modalities) && modalities.some((m) => typeof m === 'string' && m.startsWith('image/'))

/**
 * `GET /v1/models` on OpenCode Go. Keep chat models only (decision/embedding
 * entries share the list); ids are the bare Go model ids, without the
 * `opencode-go/` OpenCode config prefix.
 */
export function parseOpenCodeModels(body: unknown): ModelInfo[] {
  const data = (body as { data?: OpenCodeModel[] }).data ?? []
  return data
    .filter((m): m is OpenCodeModel & { id: string } => m.type === 'chat' && typeof m.id === 'string' && Boolean(m.id))
    .map((m) => ({
      id: m.id,
      name: m.name || m.id,
      inputImage: hasImageModality(m.modalities?.input),
      outputImage: hasImageModality(m.modalities?.output),
      structured: m.capabilities?.structured_output === true,
      contextLength: m.limit?.context || undefined,
    }))
}
