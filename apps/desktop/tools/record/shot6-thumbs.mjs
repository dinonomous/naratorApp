// Step 6: a series' Videos tab; each REAL generated recap thumbnail resolves in turn (blurred and
// desaturated -> sharp), then a close look at one. Recording-only CSS; nothing is clicked that
// could start a paid generation (no Thumbnail / Re-render buttons).
import { session, sleep } from './rec.mjs'
const OUT = process.env.REC_OUT
const slug = process.env.SLUG ?? 'the-mafia-nanny-legacy'

const STAGE = `(() => {
  window.__thumbs = [...document.querySelectorAll('img')].filter((i) => i.getBoundingClientRect().width > 250 && i.getBoundingClientRect().top < 1080);
  for (const i of __thumbs) { i.style.transition = 'none'; i.style.opacity = '.85'; i.style.filter = 'blur(30px) saturate(0) brightness(1.35)'; i.style.transform = 'scale(1.06)'; }
  return __thumbs.length;
})()`
const REVEAL = `new Promise(async (done) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (const i of __thumbs) {
    i.style.transition = 'opacity .5s, filter 1.4s cubic-bezier(.2,.7,.2,1), transform 1.4s cubic-bezier(.2,.7,.2,1)';
    i.style.opacity = '1'; i.style.filter = 'none'; i.style.transform = 'none';
    await sleep(520);
  }
  await sleep(900);
  done(__thumbs.length);
})`

const r = await session()
try {
  await r.go(`/library/series/videos?slug=${slug}`, 3000)
  await r.waitFor(
    `[...document.querySelectorAll('img')].filter(i => i.getBoundingClientRect().width > 250).every(i => i.complete && i.naturalWidth)`,
  )
  await sleep(600)
  console.log('thumbs', await r.c.evaluate(STAGE))
  await r.move(1500, 1000, 50)
  await sleep(500)

  await r.start(OUT + '/frames6')
  await sleep(900)
  await r.zoom(1.25, 1020, 560, 300)
  await r.c.evaluate(REVEAL)
  const first = JSON.parse(
    await r.c.evaluate(
      `JSON.stringify((() => { const b = __thumbs[0].getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } })())`,
    ),
  )
  await r.zoom(1.9, first.x, first.y + 40)
  await r.move(first.x + 60, first.y + 30, 900)
  await sleep(1800)
  await r.zoom(1)
  await sleep(1400)
  console.log(await r.stop(OUT + '/step-6-thumbnail.mp4'))
} finally {
  await r.c.evaluate(`for (const i of window.__thumbs ?? []) { i.style.cssText = '' }`).catch(() => {})
  await r.done()
}
