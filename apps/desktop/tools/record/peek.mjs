import { connect } from './cdp.mjs'
const c = await connect()
console.log(
  await c.evaluate(`(() => {
  const sc = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 500 && getComputedStyle(e).overflowY !== 'visible').sort((a,b) => b.scrollHeight - a.scrollHeight)[0];
  const w = document.querySelector('[aria-label="Chapter image with panel boxes"]');
  const before = [sc.scrollHeight, Math.round(w.getBoundingClientRect().width)];
  w.style.zoom = '0.42';
  const after = [sc.scrollHeight, Math.round(w.getBoundingClientRect().width), getComputedStyle(w).zoom];
  w.style.width = '42%'; 
  const width42 = [sc.scrollHeight, Math.round(w.getBoundingClientRect().width)];
  w.style.zoom = ''; w.style.width = '';
  return JSON.stringify({ before, after, width42 });
})()`),
)
c.close()
