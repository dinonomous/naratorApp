// Pins source routing so a new adapter cannot silently fall through to Puppeteer or misread MangaDex UUID chapters.
import assert from 'node:assert/strict'
import { createChapterImageProvider, sourceIdForViewerUrl } from '../../main/features/sources/factory'
import type { MangaSource } from '../../main/features/sources/types'

const source = (id: string): MangaSource => ({
  id,
  name: id,
  search: async () => [],
  getSeries: async () => {
    throw new Error('unused')
  },
  getChapters: async () => [],
  getChapterImageUrls: async (url) => [`${id}:${url}`],
})
const lookup = (id: string) => source(id)
const generic = async (url: string) => [`generic:${url}`]

async function main() {
  assert.equal(sourceIdForViewerUrl('cd4cbe04-56b0-4d0b-9a46-4f3db97be0a9'), 'mangadex')
  assert.equal(sourceIdForViewerUrl('https://www.webtoons.com/en/fantasy/example/list?title_no=1'), 'webtoons')
  assert.equal(sourceIdForViewerUrl('https://asurascans.com/comics/example/chapter/1'), 'asura')
  assert.equal(sourceIdForViewerUrl('https://reader.example/chapter/1'), null)
  assert.equal((await createChapterImageProvider('mangadex', 'chapter', lookup, generic).getImageUrls())[0], 'mangadex:chapter')
  assert.equal(
    (await createChapterImageProvider(null, 'https://reader.example/chapter/1', lookup, generic).getImageUrls())[0],
    'generic:https://reader.example/chapter/1',
  )
}

void main().then(() => console.log('sourceFactory.check.ts: all assertions passed'))
