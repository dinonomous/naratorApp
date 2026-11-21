import { cleanText, type EngineSpec } from '../types'

/** An OpenRouter speech model can't mix voices; emotion reaches it as pace and pauses (engines/audio.ts). */
export interface OpenRouterVoiceSettings {
  /** e.g. `openai/gpt-4o-mini-tts`; empty = not chosen yet. */
  model: string
  /** One of the model's `supported_voices`. Required (`problem`): one narrator, one voice. */
  voice: string
}

export const openrouterSpec: EngineSpec<OpenRouterVoiceSettings> = {
  name: 'OpenRouter',
  note: 'Online · billed per line',
  languages: ['en'],
  defaults: { model: '', voice: '' },
  normalize: (raw) => ({ model: cleanText(raw.model, '', 200), voice: cleanText(raw.voice, '', 100) }),
  problem: (s) =>
    !s.model
      ? 'Choose an OpenRouter speech model for this voice.'
      : // Without a named voice some models (fish-audio, 2026-10-17) invent a new speaker per request: every panel a
        // different person. A narrator must be one voice, so a voice is required.
        !s.voice
        ? 'Choose a voice — without one, some models use a different speaker for every line.'
        : null,
  audible: (s) => s,
  label: (s) => s.model,
  summary: (s) => ({ name: s.voice || 'No voice chosen', detail: s.model || 'no model' }),
  leans: () => false,
}
