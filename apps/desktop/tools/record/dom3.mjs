import { session, sleep } from "./rec.mjs";
const r = await session();
await r.go("/library/chapter?slug=the-mafia-nanny-legacy&chapter=40&stage=castId", 3500);
await r.c.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim().startsWith('All panels'))?.click()`);
await sleep(2000);
console.log(await r.c.evaluate(`(() => {
  const tag = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && /^davina$/i.test(e.textContent.trim()));
  const chain = []; let e = tag; for (let i = 0; i < 5 && e; i++, e = e.parentElement) chain.push([e.tagName, e.className.toString().slice(0, 120)]);
  const sc = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 300 && getComputedStyle(e).overflowY !== 'visible').sort((a,b) => b.scrollHeight - a.scrollHeight)[0];
  return JSON.stringify({ chain, sc: sc?.className.toString().slice(0, 100), scH: [sc?.scrollHeight, sc?.clientHeight] });
})()`));
await r.done();
