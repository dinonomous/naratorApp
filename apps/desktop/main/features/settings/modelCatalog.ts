import { config } from '~/core/config'
import { getApiKey, PROVIDER_LABELS, type LlmProvider, type ModelInfo, type Provider } from '~/shared/settings'
import { parseGeminiModels, parseOpenCodeModels, parseOpenRouterModels, parseSarvamModels } from './catalogParse'

/**
 * What each provider offers, for the Settings model pickers.
 *
 * Cached as a PROMISE per provider for the session — the cache and the dedupe
 * in one, same as openrouterRouting.ts — so seven model rows asking about
 * OpenRouter at once cost one request. A failure is not cached. Saving or
 * removing a key drops that provider's entry (`forgetCatalog`).
 *
 * OpenRouter, Sarvam and OpenCode Go list their models publicly, so no key is
 * sent; Gemini's listing needs one, which makes loading it the key check as well.
 */

const TIMEOUT_MS = 15_000
const cache = new Map<Provider, Promise<ModelInfo[]>>()

async function getJson(provider: Provider, url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (response.ok) return response.json()

  // The provider's own words beat a status code: Gemini answers a bad key with
  // a 400 ("API key not valid"), not a 401, so the status alone can't tell a
  // rejected key from a malformed request.
  const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null
  const detail = body?.error?.message ?? `HTTP ${response.status}`
  const label = PROVIDER_LABELS[provider]
  if (response.status === 401 || response.status === 403 || /api key/i.test(detail)) {
    throw new Error(`${label} rejected the API key: ${detail}`)
  }
  throw new Error(`${label} model list failed: ${detail}`)
}

async function fetchCatalog(provider: LlmProvider): Promise<ModelInfo[]> {
  if (provider === 'openrouter') {
    const base = config.openrouterBaseUrl.replace(/\/$/, '')
    return parseOpenRouterModels(await getJson(provider, `${base}/models?output_modalities=all`))
  }
  if (provider === 'sarvam') {
    const base = config.sarvamBaseUrl.replace(/\/$/, '')
    return parseSarvamModels(await getJson(provider, `${base}/models`))
  }
  if (provider === 'opencode') {
    return parseOpenCodeModels(await getJson(provider, config.opencodeModelsUrl))
  }

  const key = getApiKey('gemini')
  const models: ModelInfo[] = []
  let pageToken: string | undefined
  do {
    const url = new URL('https://generativelanguage.googleapis.com/v1beta/models')
    url.searchParams.set('pageSize', '1000')
    if (pageToken) url.searchParams.set('pageToken', pageToken)
    // Header, not `?key=`: a key in a URL ends up in logs and error messages.
    const page = parseGeminiModels(await getJson(provider, url.toString(), { 'x-goog-api-key': key }))
    models.push(...page.models)
    pageToken = page.nextPageToken
  } while (pageToken)
  return models
}

export function listModels(provider: LlmProvider, refresh = false): Promise<ModelInfo[]> {
  let entry = refresh ? undefined : cache.get(provider)
  if (!entry) {
    entry = fetchCatalog(provider)
      .then((models) => models.sort((a, b) => a.id.localeCompare(b.id)))
      .catch((err) => {
        cache.delete(provider)
        throw err
      })
    cache.set(provider, entry)
  }
  return entry
}

export function forgetCatalog(provider: Provider): void {
  cache.delete(provider)
}
