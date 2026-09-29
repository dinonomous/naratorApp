import sharp from 'sharp'
import log from '~/core/logger'
import { config, thumbnailConfig } from '~/core/config'
import { recordUsage, type LlmUsageEvent } from '~/shared/llm/usageTracker'
import { getApiKey, getModelChoice } from '~/shared/settings'

/**
 * OpenRouter image generation. This is a DIFFERENT endpoint from every other
 * model call in the app: `POST /api/v1/images`, not `/chat/completions`, so it
 * does not go through LLMService — there is no message list, no schema, and
 * the bytes come back as base64 rather than as content parts.
 *
 *   { model, prompt, size, seed, input_references: [{type, image_url:{url}}] }
 *   -> { data: [{ b64_json, media_type }], usage: { cost } }
 *
 * ponytail: reference panels go up as `data:` URLs. There is no hosted-URL
 * fallback — the app's asset server (shared/storage/server.ts) binds 127.0.0.1
 * with a per-launch token and is unreachable from OpenRouter — so if data URLs
 * are ever rejected, the fix is an upload step, not a URL swap.
 */

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504])

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export interface GenerateImageOptions {
  /** Data URLs of reference art. FLUX.2 conditions character/style on these. */
  references?: string[]
  model?: string
  width?: number
  height?: number
  seed?: number
  timeoutMs?: number
  signal?: AbortSignal
}

interface ImagesResponse {
  data?: { b64_json?: string; media_type?: string }[]
  usage?: { cost?: number }
  error?: { message?: string }
}

/**
 * Returns PNG bytes at exactly width x height. The resize is not cosmetic:
 * `size` is a request, not a guarantee — providers round to their own
 * supported buckets — and the video/upload side downstream assumes 16:9.
 */
export async function generateImage(prompt: string, opts: GenerateImageOptions = {}): Promise<Buffer> {
  // Both throw naming the Settings row to fix when unset.
  const apiKey = getApiKey('openrouter')
  const model = (opts.model || getModelChoice('thumbnailImage').model).trim()
  const width = opts.width ?? thumbnailConfig.width
  const height = opts.height ?? thumbnailConfig.height
  // Random by default: the button must produce a NEW image every press, and a
  // seed derived from the slug/content made every regenerate return the same art.
  const seed = opts.seed ?? Math.floor(Math.random() * 2 ** 31)

  const body = {
    model,
    prompt,
    // `aspect_ratio`, not `size`: measured across five providers, every one
    // honoured this and returned a full-bleed 16:9 frame, while an exact
    // `size` is quietly ignored by models that only generate their own
    // buckets (OpenAI's sizes are fixed; FLUX lists only `seed` as a
    // supported parameter). The resize below is still what guarantees it.
    aspect_ratio: '16:9',
    seed,
    ...(opts.references?.length
      ? {
          input_references: opts.references.map((url) => ({
            type: 'image_url' as const,
            image_url: { url },
          })),
        }
      : {}),
  }

  // Not a LangChain call, so it books itself: once per image, success or final failure.
  const startedAt = Date.now()
  const book = (outcome: Pick<LlmUsageEvent, 'ok' | 'costUsd' | 'error'>) =>
    recordUsage({
      label: 'thumbnail:image',
      provider: 'openrouter',
      model,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cachedTokens: 0,
      latencyMs: Date.now() - startedAt,
      ...outcome,
    })

  let lastError: unknown
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (opts.signal?.aborted) throw new Error('cancelled')
    try {
      const controller = new AbortController()
      const onAbort = () => controller.abort()
      opts.signal?.addEventListener('abort', onAbort)
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 180_000)

      let response: Response
      try {
        response = await fetch(`${config.openrouterBaseUrl.replace(/\/$/, '')}/images`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        })
      } finally {
        clearTimeout(timer)
        opts.signal?.removeEventListener('abort', onAbort)
      }

      if (RETRYABLE_STATUS.has(response.status)) {
        const wait = Math.min(2 ** attempt, 30) * 1000
        log.warn(`[thumbnail] OpenRouter images HTTP ${response.status}; retry in ${wait / 1000}s (${attempt}/3)`)
        await sleep(wait)
        continue
      }

      const text = await response.text()
      let payload: ImagesResponse
      try {
        payload = JSON.parse(text) as ImagesResponse
      } catch {
        throw new Error(`OpenRouter images returned non-JSON (HTTP ${response.status}): ${text.slice(0, 300)}`)
      }
      if (!response.ok || payload.error) {
        throw new Error(`OpenRouter images failed (HTTP ${response.status}): ${payload.error?.message ?? text.slice(0, 300)}`)
      }

      const b64 = payload.data?.[0]?.b64_json
      if (!b64) throw new Error(`OpenRouter images returned no image: ${text.slice(0, 300)}`)

      const cost = payload.usage?.cost
      log.info(`[thumbnail] ${model} returned an image${cost != null ? ` (cost $${cost.toFixed(4)})` : ''}`)
      book({ ok: true, costUsd: cost })

      return await sharp(Buffer.from(b64, 'base64'))
        .resize(width, height, { fit: 'cover' })
        .png()
        .toBuffer()
    } catch (err) {
      if (opts.signal?.aborted) throw new Error('cancelled')
      lastError = err
      if (attempt < 3) {
        const wait = Math.min(2 ** attempt, 15) * 1000
        log.warn(`[thumbnail] OpenRouter images error: ${err}; retry in ${wait / 1000}s`)
        await sleep(wait)
      }
    }
  }
  const error = lastError instanceof Error ? lastError : new Error(String(lastError))
  book({ ok: false, error: error.message })
  throw error
}
