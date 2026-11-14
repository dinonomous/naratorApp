import * as cheerio from 'cheerio'
import { z } from 'zod'
import { httpGet } from '../shared/http'
import { isComizyUrl, COMIZY_ORIGIN } from './urls'

const chapterData = z.object({
  props: z.object({
    pageProps: z.object({
      initialChapter: z.object({ images: z.array(z.string()).min(1) }),
    }),
  }),
})

/** The reader virtualizes its DOM: only the bootstrap data contains every page. */
export function parseComizyChapterImages(html: string): string[] {
  const json = cheerio.load(html)('script#__NEXT_DATA__').text()
  if (!json) throw new Error('Comizy chapter data not found; the reader may have changed or blocked the request.')
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    throw new Error('Comizy chapter data is not valid JSON; the reader may have changed.')
  }
  const parsed = chapterData.safeParse(data)
  if (!parsed.success) throw new Error('Comizy chapter data has a missing or invalid image list; the reader may have changed.')
  // Reject a broken entry instead of silently importing an incomplete chapter.
  // Do not sort or deduplicate: this array is the reader's page sequence.
  return parsed.data.props.pageProps.initialChapter.images.map((image, index) => {
    try {
      const url = new URL(image)
      if (!/^https?:\/\//i.test(image) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('Unsupported image URL')
      }
      return url.href
    } catch {
      throw new Error(`Invalid image URL for Comizy page ${index + 1}.`)
    }
  })
}

export async function getComizyChapterImageUrls(url: string, userAgent: string): Promise<string[]> {
  if (!isComizyUrl(url)) throw new Error('Expected an HTTP(S) chapter URL on comizy.io.')
  const response = await httpGet(url, { headers: { 'User-Agent': userAgent, Referer: `${COMIZY_ORIGIN}/` } })
  return parseComizyChapterImages(await response.text())
}
