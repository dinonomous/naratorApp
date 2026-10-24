import sharp from 'sharp'
import log from '~/core/logger'
import { thumbnailConfig } from '~/core/config'
import { remoteCall } from '~/shared/remote'
import { contentText } from '~/shared/llm/callTrace'
import { getModelChoice } from '~/shared/settings'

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
  // Throws naming the Settings row to fix when unset (the key is read by the transport).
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

  // Not a LangChain call: the remote transport books it (once per image), retries the transient failures,
  // and merges Stop with the timeout (shared/remote, plan 20).
  const payload = await remoteCall<ImagesResponse>({
    provider: 'openrouter',
    path: '/images',
    body,
    signal: opts.signal,
    timeoutMs: opts.timeoutMs,
    parse: async (response) => {
      const text = await response.text()
      const parsed = JSON.parse(text) as ImagesResponse
      // A 200 can still carry an error, or no image at all: both are the vendor failing, said in its words.
      if (parsed.error || !parsed.data?.[0]?.b64_json)
        throw new Error(parsed.error?.message ?? `no image in the answer: ${text.slice(0, 300)}`)
      return parsed
    },
    usage: {
      label: 'thumbnail:image',
      model,
      cost: (_response, value) => value.usage?.cost,
      prompt: [
        { role: 'prompt', content: prompt },
        ...(opts.references ?? []).map((url) => ({ role: 'reference', content: contentText([{ type: 'image_url', image_url: { url } }]) })),
      ],
      describe: () => '[image]',
    },
  })

  const cost = payload.usage?.cost
  log.info(`[thumbnail] ${model} returned an image${cost != null ? ` (cost $${cost.toFixed(4)})` : ''}`)
  return await sharp(Buffer.from(payload.data![0].b64_json!, 'base64')).resize(width, height, { fit: 'cover' }).png().toBuffer()
}
