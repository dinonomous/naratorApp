/**
 * Which model does what — the table Settings edits and every LLM call reads.
 *
 * Import-free on purpose: the renderer value-imports it (labels, allowed
 * providers, requirements) and tools/checks/ runs it under plain node, so both sides
 * judge a model against the SAME requirements.
 */

/** The providers that serve models to the slots below. */
export const LLM_PROVIDERS = ['gemini', 'openrouter', 'sarvam', 'opencode'] as const
export type LlmProvider = (typeof LLM_PROVIDERS)[number]

/** Every provider that holds a key in Settings → Providers: the model providers, and speech-only vendors. */
export const PROVIDERS = [...LLM_PROVIDERS, 'elevenlabs'] as const
export type Provider = (typeof PROVIDERS)[number]

export const PROVIDER_LABELS: Record<Provider, string> = {
  gemini: 'Gemini',
  openrouter: 'OpenRouter',
  sarvam: 'Sarvam',
  opencode: 'OpenCode Go',
  elevenlabs: 'ElevenLabs',
}

export const THINKING_LEVELS = ['off', 'low', 'medium', 'high'] as const
export type Thinking = (typeof THINKING_LEVELS)[number]

/** What a model must be able to do for a slot. Unset = not required. */
export interface SlotNeeds {
  imageInput?: boolean
  imageOutput?: boolean
  structured?: boolean
}

export interface SlotDef {
  label: string
  purpose: string
  needs: SlotNeeds
  providers: readonly Provider[]
  /** null = the slot has no thinking setting at all (image generation). */
  defaultThinking: Thinking | null
  /** Shown as the model field's placeholder — a known-good starting point, not a default. */
  example: string
}

/**
 * Four slots, split by what the model must be able to DO, not by which stage
 * calls it. Several stages share one: the tag pass, story memory, the outro,
 * cast resolve and the thumbnail hook are all general reasoning over text
 * against a JSON schema, so one good general model serves them all; the
 * thumbnail prompt writer is handed panel crops, so it rides on vision.
 */
export const MODEL_SLOTS = {
  vision: {
    label: 'Vision',
    purpose: 'Reads each panel (scene, dialogue, who is in it) and writes the thumbnail prompt from panel crops.',
    needs: { imageInput: true, structured: true },
    // Sarvam is text-only; "Sarvam Vision" is a document-OCR job API, not a VLM.
    providers: ['gemini', 'openrouter', 'opencode'],
    defaultThinking: 'off',
    example: 'qwen/qwen3.8-flash',
  },
  general: {
    label: 'General',
    purpose: 'Tag pass, story memory, outro, cast resolve, thumbnail hook — text reasoning against a schema.',
    needs: { structured: true },
    providers: LLM_PROVIDERS,
    // The thumbnail hook is a ~180-beat ranking over ~18k tokens: on
    // gemini-3.5-flash-lite it skipped the range's actual peak for whatever sat
    // at the end of the context (2026-08-29). Don't put a lite tier here.
    // Cast resolve ignores this and always runs with thinking off — see
    // resolveGroups.ts: a capped budget cut its answers short.
    defaultThinking: 'low',
    example: 'deepseek/deepseek-v4-flash-0731',
  },
  narrate: {
    label: 'Narrate (prose)',
    purpose: 'Writes the narration itself. Plain prose, so any text model works — pick it for how it writes.',
    needs: {},
    providers: LLM_PROVIDERS,
    // Off: this is the slot most likely to run a creative finetune, and most
    // (cydonia, unslopnemo, euryale) don't implement `reasoning`. OpenRouter's
    // require_parameters then filters out every host and the call fails as a
    // routing error. Turn it on only for a model that lists reasoning support.
    defaultThinking: 'off',
    example: 'moonshotai/kimi-k2.5',
  },
  thumbnailImage: {
    label: 'Thumbnail image',
    purpose: 'Generates the thumbnail art.',
    needs: { imageOutput: true },
    // Bake-off 2026-08-29, one three-beat prompt across five models:
    // bytedance-seed/seedream-5-0-pro ($0.045) staged every beat and rendered
    // the title cleanly; openai/gpt-image-2 ($0.034) was the cheapest good one
    // but drifted into cleavage emphasis with a reference attached;
    // black-forest-labs/flux.2-max rendered NO title text at all — avoid.
    // Only OpenRouter's /images endpoint is implemented (openrouterImage.ts).
    providers: ['openrouter'],
    defaultThinking: null,
    example: 'bytedance-seed/seedream-5-0-pro',
  },
} as const satisfies Record<string, SlotDef>

export type ModelSlot = keyof typeof MODEL_SLOTS
export const SLOT_IDS = Object.keys(MODEL_SLOTS) as ModelSlot[]

export interface ModelChoice {
  provider: LlmProvider
  model: string
  thinking: Thinking
}

/** One provider's catalog entry, normalized. `structured` = can enforce a JSON schema. */
export interface ModelInfo {
  id: string
  name: string
  inputImage: boolean
  outputImage: boolean
  structured: boolean
  contextLength?: number
}

/** Human-readable requirements `model` fails for `slot`; empty = it fits. */
export function unmetNeeds(slot: ModelSlot, model: ModelInfo): string[] {
  const needs: SlotNeeds = MODEL_SLOTS[slot].needs
  const unmet: string[] = []
  if (needs.imageInput && !model.inputImage) unmet.push("doesn't accept images")
  if (needs.imageOutput && !model.outputImage) unmet.push("doesn't generate images")
  if (needs.structured && !model.structured) unmet.push("can't enforce a JSON schema")
  return unmet
}

export function isProviderAllowed(slot: ModelSlot, provider: Provider): boolean {
  return (MODEL_SLOTS[slot].providers as readonly Provider[]).includes(provider)
}
