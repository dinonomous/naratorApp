// Off camera: screenshot the chunk canvas at several scroll offsets to pick a colourful start.
import { session, sleep } from './rec.mjs'
import fs from 'fs'
const [slug, n, out] = process.argv.slice(2)
const r = await session()
await r.go(`/library/chapter?slug=${slug}&chapter=${n}&stage=chunk`, 3500)
const sc = `[...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 500 && getComputedStyle(e).overflowY !== 'visible').sort((a,b) => b.scrollHeight - a.scrollHeight)[0]`
console.log(await r.c.evaluate(`(() => { const e = ${sc}; return [e.scrollHeight, e.clientHeight, e.className.slice(0,60)] })()`))
for (const y of [0, 2500, 5000, 7500, 10000, 12500]) {
  await r.c.evaluate(`${sc}.scrollTop = ${y}`)
  await sleep(900)
  fs.writeFileSync(
    `${out}-${y}.jpg`,
    Buffer.from(
      (
        await r.c.send('Page.captureScreenshot', {
          format: 'jpeg',
          quality: 40,
          clip: { x: 300, y: 100, width: 720, height: 980, scale: 0.35 },
        })
      ).data,
      'base64',
    ),
  )
}
await r.c.evaluate(`${sc}.scrollTop = 0`)
await r.done()
