import { remoteCall } from '~/shared/remote'

export interface SpeechModel {
  id: string
  name: string
  voices: string[]
}

let catalog: Promise<SpeechModel[]> | undefined

/** OpenRouter's speech models and the voices each supports. One fetch per session; a failure isn't cached. */
export function listSpeechModels(refresh = false): Promise<SpeechModel[]> {
  if (refresh || !catalog) {
    catalog = remoteCall({
      provider: 'openrouter',
      path: '/models?output_modalities=speech',
      parse: async (response) => {
        const { data } = (await response.json()) as { data?: { id: string; name?: string; supported_voices?: string[] }[] }
        // Only models with named voices: the others (fish-audio) pick a new speaker per request, and a narrator
        // that changes voice every panel is unusable.
        return (data ?? [])
          .map((m) => ({ id: m.id, name: m.name ?? m.id, voices: m.supported_voices ?? [] }))
          .filter((m) => m.voices.length > 0)
          .sort((a, b) => a.name.localeCompare(b.name))
      },
    })
    catalog.catch(() => {
      catalog = undefined
    })
  }
  return catalog
}
