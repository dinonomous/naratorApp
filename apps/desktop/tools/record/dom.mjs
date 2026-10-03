import { session, sleep } from './rec.mjs'
import fs from 'fs'
const r = await session()
await r.go(`/library/chapter?slug=the-mafia-nanny-legacy&chapter=41&stage=chunk`, 3500)
// the canvas boxes: absolutely positioned children of the strip container
console.log(
  await r.c.evaluate(`(() => {
  const sc = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 500 && getComputedStyle(e).overflowY !== 'visible').sort((a,b) => b.scrollHeight - a.scrollHeight)[0];
  const abs = [...sc.querySelectorAll('*')].filter(e => getComputedStyle(e).position === 'absolute');
  const sample = abs.slice(0, 6).map(e => [e.tagName, e.className.toString().slice(0, 140), e.innerText.slice(0, 10), Math.round(e.getBoundingClientRect().height)]);
  return JSON.stringify({ n: abs.length, sample, img: sc.querySelector('img')?.className, scClass: sc.className });
})()`),
)
fs.writeFileSync(
  process.env.S + '/c41.jpg',
  Buffer.from((await r.c.send('Page.captureScreenshot', { format: 'jpeg', quality: 50 })).data, 'base64'),
)
await r.click('button', /^Frames$/, { ms: 200, after: 1500 })
console.log(
  await r.c.evaluate(
    `(() => { const imgs = [...document.querySelectorAll('img')].filter(i => i.getBoundingClientRect().width > 50); const p = imgs[3]?.parentElement; return JSON.stringify({ n: imgs.length, cls: imgs[3]?.className, parent: p?.className.toString().slice(0,140), gp: p?.parentElement?.className.toString().slice(0,140) }) })()`,
  ),
)
fs.writeFileSync(
  process.env.S + '/c41-frames.jpg',
  Buffer.from((await r.c.send('Page.captureScreenshot', { format: 'jpeg', quality: 50 })).data, 'base64'),
)
await r.done()
