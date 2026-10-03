import { session, sleep } from './rec.mjs'
import fs from 'fs'
const [path, out] = process.argv.slice(2)
const r = await session()
await r.go(path, 3500)
console.log(
  await r.c.evaluate(
    `JSON.stringify([...document.querySelectorAll('button,[role=tab]')].filter(e=>e.getClientRects().length).map(e=>{const b=e.getBoundingClientRect();return [(e.innerText||e.getAttribute('aria-label')||'').slice(0,28).replace(/\\n/g,' '),Math.round(b.x),Math.round(b.y)]}))`,
  ),
)
fs.writeFileSync(out, Buffer.from((await r.c.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 })).data, 'base64'))
await r.done()
