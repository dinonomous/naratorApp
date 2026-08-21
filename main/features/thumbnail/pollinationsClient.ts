import { config, thumbnailConfig } from '~/core/config'

/** Ported from `app/thumbnail/pollinations_client.py::fetch_image_bytes`. */

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504])

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export interface FetchThumbnailImageOptions {
  model: string
  width: number
  height: number
  seed: number
  timeoutMs?: number
}

/** Downloads a generated image from Pollinations (GET /image/{prompt}). */
export async function fetchThumbnailImageBytes(
  prompt: string,
  opts: FetchThumbnailImageOptions,
): Promise<Buffer> {
  if (!config.pollinationsApiKey) {
    throw new Error('POLLINATIONS_API_KEY is not set. Add it to .env.')
  }

  const url = `${thumbnailConfig.pollinationsBase.replace(/\/$/, '')}/image/${encodeURIComponent(prompt)}`
  const params = new URLSearchParams({
    model: opts.model,
    width: String(opts.width),
    height: String(opts.height),
    seed: String(opts.seed),
    nologo: 'true',
  })

  let lastError: unknown
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 120_000)
      let response: Response
      try {
        response = await fetch(`${url}?${params.toString()}`, {
          headers: { Authorization: `Bearer ${config.pollinationsApiKey}` },
          signal: controller.signal,
        })
      } finally {
        clearTimeout(timer)
      }

      if (RETRYABLE_STATUS.has(response.status)) {
        const wait = Math.min(2 ** attempt, 30) * 1000
        console.warn(`[thumbnail] Pollinations HTTP ${response.status}; retry in ${wait / 1000}s (${attempt}/3)...`)
        await sleep(wait)
        continue
      }
      if (!response.ok) {
        throw new Error(`Pollinations request failed: HTTP ${response.status}`)
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase()
      const buffer = Buffer.from(await response.arrayBuffer())
      if (!contentType.startsWith('image/')) {
        throw new Error(
          `Pollinations returned non-image Content-Type: ${contentType} ` +
            `(body starts with ${JSON.stringify(buffer.subarray(0, 200).toString())})`,
        )
      }
      return buffer
    } catch (err) {
      lastError = err
      if (attempt < 3) {
        const wait = Math.min(2 ** attempt, 15) * 1000
        console.warn(`[thumbnail] Pollinations request error: ${err}; retry in ${wait / 1000}s...`)
        await sleep(wait)
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}
