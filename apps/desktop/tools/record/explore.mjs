import { session, sleep } from './rec.mjs'
const r = await session()
const id = await r.c.evaluate(
  `window.trpc.scrapers.search.query({sourceId:'mangadex',query:'eminence in shadow'}).then(x=>x[0].externalId ?? x[0].id)`,
)
await r.go(`/browse/series/?sourceId=mangadex&externalId=${id}`)
await r.waitFor(`document.body.innerText.includes('All 95 chapters')`)
console.log(
  id,
  await r.c.evaluate(
    `JSON.stringify([...document.querySelectorAll('button,[role=tab],[role=checkbox],label,input')].filter(e=>e.getClientRects().length).map(e=>{const b=e.getBoundingClientRect();return [e.tagName,e.getAttribute('role')||e.type||'',(e.innerText||e.placeholder||e.getAttribute('aria-label')||'').slice(0,30).replace(/\\n/g,' '),Math.round(b.x),Math.round(b.y)]}).slice(0,25))`,
  ),
)
await r.done()
