import assert from 'node:assert/strict'
import { getComizyChapterImageUrls, parseComizyChapterImages } from '../../main/features/sources/comizy/api'
import { isComizyUrl } from '../../main/features/sources/comizy/urls'
import { imageDownloadHeaders } from '../../main/features/sources/shared/imageHeaders'
import { HttpStatusError } from '../../main/features/sources/shared/http'

// Comizy initially renders only three of fourteen pages. DOM-only extraction
// truncates the chapter; every bootstrap URL must survive in its original order.
const images = Array.from({ length: 14 }, (_, i) => `https://x1.cmzcdn.org/page-${i + 1}.webp`)
const html = (urls: unknown) =>
  `<img data-reader-page src="${images[0]}"><img data-reader-page src="${images[1]}"><img data-reader-page src="${images[2]}">
  <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { initialChapter: { images: urls } } } })}</script>`

assert.deepEqual(parseComizyChapterImages(html(images)), images)
assert.throws(() => parseComizyChapterImages('<html>Blocked</html>'), /chapter data not found/)
for (const invalid of [[], null, {}, 'image', [...images, null]]) {
  assert.throws(() => parseComizyChapterImages(html(invalid)), /missing or invalid image list/)
}
assert.throws(() => parseComizyChapterImages('<script id="__NEXT_DATA__">{bad json</script>'), /not valid JSON/)
assert.throws(() => parseComizyChapterImages('<script id="__NEXT_DATA__">null</script>'), /missing or invalid image list/)
assert.throws(() => parseComizyChapterImages(html(['data:image/png;base64,abc'])), /Invalid image URL/)
for (const invalid of ['https://', '/page.webp', 'ftp://cdn.example/page.webp', 'https://user:pass@cdn.example/page.webp']) {
  assert.throws(() => parseComizyChapterImages(html([images[0], invalid])), /Comizy page 2/)
}
assert.deepEqual(parseComizyChapterImages(html([images[1], images[0], images[1]])), [images[1], images[0], images[1]])
assert.equal(isComizyUrl('https://comizy.io/series/chapter-61'), true)
assert.equal(isComizyUrl('https://www.comizy.io/series/chapter-61'), true)
assert.equal(isComizyUrl('https://comizy.io.example/series/chapter-61'), false)
for (const invalid of ['', 'not a URL', 'ftp://comizy.io/chapter-61', 'https://user@comizy.io/chapter-61']) {
  assert.equal(isComizyUrl(invalid), false)
}

assert.equal(imageDownloadHeaders(images[0], 'test-agent').Referer, 'https://comizy.io/')
assert.equal(imageDownloadHeaders('https://cmzcdn.org/page.webp', 'test-agent').Referer, 'https://comizy.io/')
assert.equal(imageDownloadHeaders('https://webtoon-phinf.pstatic.net/page.jpg', 'test-agent').Referer, 'https://www.webtoons.com/')
for (const url of ['https://cmzcdn.org.example/page.webp', 'https://example.org/webtoon-phinf.pstatic.net']) {
  assert.deepEqual(imageDownloadHeaders(url, 'test-agent'), { 'User-Agent': 'test-agent' })
}

async function transport() {
  const originalFetch = globalThis.fetch
  let requests = 0
  let status = 200
  globalThis.fetch = async (input, init) => {
    requests++
    assert.equal(String(input), 'https://comizy.io/series/chapter-61')
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('user-agent'), 'test-agent')
    assert.equal(headers.get('referer'), 'https://comizy.io/')
    assert.ok(init?.signal, 'shared HTTP transport supplies a timeout')
    return new Response(html(images), { status })
  }
  try {
    await assert.rejects(getComizyChapterImageUrls('https://other.example/chapter-61', 'test-agent'), /Expected an HTTP/)
    assert.equal(requests, 0, 'unsupported hosts fail before making a request')
    assert.deepEqual(await getComizyChapterImageUrls('https://comizy.io/series/chapter-61', 'test-agent'), images)
    status = 403
    await assert.rejects(
      getComizyChapterImageUrls('https://comizy.io/series/chapter-61', 'test-agent'),
      (error) => error instanceof HttpStatusError && error.status === 403,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
}

void transport().then(() => console.log('comizy.check.ts: all assertions passed'))
