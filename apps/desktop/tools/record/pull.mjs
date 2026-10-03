import { connect } from './cdp.mjs'
const [slug, n, url] = process.argv.slice(2)
const c = await connect()
const t = Date.now()
console.log(
  await c.evaluate(
    `window.trpc.chapters.scrapeAndRegister.mutate({ seriesSlug: ${JSON.stringify(slug)}, chapterNumber: ${n}, url: ${JSON.stringify(url)} }).then(r => JSON.stringify(r).slice(0, 300))`,
  ),
  `${((Date.now() - t) / 1000).toFixed(1)}s`,
)
c.close()
