import { remoteCall } from '~/shared/remote'

export interface ElevenLabsCatalog {
  models: { id: string; name: string }[]
  /** `detail`: gender, accent and where the voice came from (premade, cloned, …), for the picker. */
  voices: { id: string; name: string; detail: string }[]
}

interface VoicesPage {
  voices?: { voice_id: string; name?: string; category?: string; labels?: Record<string, string> }[]
  has_more?: boolean
  next_page_token?: string | null
}

/** A library past this many pages is cut off; 1,000 voices is more than any picker can show. */
const MAX_PAGES = 10

let catalog: Promise<ElevenLabsCatalog> | undefined

/** The account's text-to-speech models and its voice library. Not billed; one fetch per session, a failure isn't cached. */
export function listElevenLabsCatalog(refresh = false): Promise<ElevenLabsCatalog> {
  if (refresh || !catalog) {
    catalog = Promise.all([listModels(), listVoices()]).then(([models, voices]) => ({ models, voices }))
    catalog.catch(() => {
      catalog = undefined
    })
  }
  return catalog
}

function listModels(): Promise<ElevenLabsCatalog['models']> {
  return remoteCall({
    provider: 'elevenlabs',
    path: '/v1/models',
    parse: async (response) => {
      const data = (await response.json()) as { model_id: string; name?: string; can_do_text_to_speech?: boolean }[]
      return data.filter((m) => m.can_do_text_to_speech).map((m) => ({ id: m.model_id, name: m.name ?? m.model_id }))
    },
  })
}

async function listVoices(): Promise<ElevenLabsCatalog['voices']> {
  const voices: ElevenLabsCatalog['voices'] = []
  let token: string | null | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ page_size: '100', ...(token ? { next_page_token: token } : {}) })
    const data = await remoteCall({
      provider: 'elevenlabs',
      path: `/v2/voices?${query}`,
      parse: (response) => response.json() as Promise<VoicesPage>,
    })
    for (const v of data.voices ?? []) {
      const { gender, accent } = v.labels ?? {}
      voices.push({ id: v.voice_id, name: v.name ?? v.voice_id, detail: [gender, accent, v.category].filter(Boolean).join(' · ') })
    }
    token = data.next_page_token
    if (!data.has_more || !token) break
  }
  return voices.sort((a, b) => a.name.localeCompare(b.name))
}
