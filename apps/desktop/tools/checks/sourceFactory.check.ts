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
  assert.equal(sourceIdForViewerUrl('https://notwebtoons.com/chapter/1'), null)
  assert.equal(sourceIdForViewerUrl('https://asurascans.com.example/chapter/1'), null)
  // Manual imports into a linked series follow the pasted URL, including
  // unknown hosts which must reach the generic reader rather than Asura.
  const comizy = 'https://comizy.io/raising-villains-the-right-way/chapter-61'
  for (const linkedSource of [null, 'asura', 'comizy']) {
    const provider = createChapterImageProvider(linkedSource, comizy, lookup, generic)
    assert.equal(provider.sourceId, 'comizy')
    assert.equal((await provider.getImageUrls())[0], `comizy:${comizy}`)
  }
  assert.equal(sourceIdForViewerUrl('https://www.comizy.io/series/chapter-61'), 'comizy')
  assert.equal(sourceIdForViewerUrl('https://comizy.io.example/chapter-61'), null)
  assert.equal(sourceIdForViewerUrl('ftp://comizy.io/chapter-61'), null)
  assert.equal(sourceIdForViewerUrl('not a URL'), null)
  const unknown = 'https://reader.example/chapter/1'
  assert.equal((await createChapterImageProvider('asura', unknown, lookup, generic).getImageUrls())[0], `generic:${unknown}`)
  const webtoons = 'https://www.webtoons.com/en/fantasy/example/viewer?title_no=1&episode_no=1'
  assert.equal((await createChapterImageProvider('asura', webtoons, lookup, generic).getImageUrls())[0], `webtoons:${webtoons}`)
  const asura = 'https://asurascans.com/comics/example/chapter/1'
  assert.equal((await createChapterImageProvider('asura', asura, lookup, generic).getImageUrls())[0], `asura:${asura}`)
  const uuid = 'cd4cbe04-56b0-4d0b-9a46-4f3db97be0a9'
  assert.equal((await createChapterImageProvider('asura', uuid, lookup, generic).getImageUrls())[0], `mangadex:${uuid}`)
  assert.equal((await createChapterImageProvider('mangadex', 'chapter', lookup, generic).getImageUrls())[0], 'mangadex:chapter')
  assert.equal(
    (await createChapterImageProvider(null, 'https://reader.example/chapter/1', lookup, generic).getImageUrls())[0],
    'generic:https://reader.example/chapter/1',
  )
}

void main().then(() => console.log('sourceFactory.check.ts: all assertions passed'))
