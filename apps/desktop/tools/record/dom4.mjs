import { session, sleep } from "./rec.mjs";
const r = await session();
await r.go("/library/chapter?slug=the-mafia-nanny-legacy&chapter=37&stage=narration", 3500);
console.log(await r.c.evaluate(`(() => {
  const leaf = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent.startsWith('Valentine arrives in Lyon'));
  const chain = []; let e = leaf; for (let i = 0; i < 5 && e; i++, e = e.parentElement) chain.push([e.tagName, e.className.toString().slice(0, 110), e.children.length]);
  const same = document.querySelectorAll(leaf.tagName + '.' + [...leaf.classList].map(c => CSS.escape(c)).join('.')).length;
  const scs = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 300 && getComputedStyle(e).overflowY !== 'visible').map(e => [e.className.toString().slice(0, 70), e.scrollHeight, Math.round(e.getBoundingClientRect().x)]);
  return JSON.stringify({ chain, same, scs });
})()`));
await r.done();
