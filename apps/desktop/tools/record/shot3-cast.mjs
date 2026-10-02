// Step 3: a chunked chapter's Cast ID grid -> Identify cast, live (local CLIP matching; the run
// stops for review before any paid stage). The wait is cut down; then the grid scrolls and each
// REAL matched face box + registry name pops in. Recording-only CSS, the app is untouched.
// REHEARSE=1 skips the run and replays only the reveal on a chapter that already has faces.
import { session, sleep } from "./rec.mjs";
const OUT = process.env.REC_OUT;
const REHEARSE = !!process.env.REHEARSE;
const [slug, n] = [process.env.SLUG ?? "the-mafia-nanny-legacy", process.env.CH ?? (REHEARSE ? "40" : "43")];
const runs = `window.trpc.pipeline.activeRuns.query().then(r => r.length)`;
const SWEEP_MS = 6000;
const FACE = ".pointer-events-none.absolute.inset-0 > .absolute.cursor-pointer";

const STAGE = `(() => {
  window.__grid = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 300 && getComputedStyle(e).overflowY !== 'visible').sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
  if (!document.getElementById('__faceCss')) {
    const st = document.createElement('style'); st.id = '__faceCss';
    st.textContent = \`
      .__hideFaces ${FACE} { opacity: 0; transform: scale(1.25); }
      .__hideFaces ${FACE}.__on { opacity: 1; transform: none; transition: opacity .3s, transform .55s cubic-bezier(.2,1.5,.4,1);
        animation: __fglow 1200ms ease-out; }
      @keyframes __fglow { 0% { box-shadow: 0 0 24px 8px rgba(46,154,99,.75), inset 0 0 0 9999px rgba(46,154,99,.28); }
                          100% { box-shadow: 0 0 0 0 rgba(46,154,99,0), inset 0 0 0 9999px rgba(46,154,99,0); } }\`;
    document.head.appendChild(st);
  }
  __grid.classList.add('__hideFaces');
  return [__grid.scrollHeight, __grid.clientHeight];
})()`;

// scroll the grid; a face pops in once its card is well into view, top to bottom
const SWEEP = `new Promise((done) => {
  const g = __grid, end = Math.min(g.scrollHeight - g.clientHeight, g.clientHeight * 2.2), t0 = performance.now();
  const ease = (u) => (u < .5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2);
  const lead = 450; // ms before scrolling starts, so the first row fills in place
  (function tick(now) {
    const u = Math.min(1, Math.max(0, now - t0 - lead) / ${SWEEP_MS});
    g.scrollTop = ease(u) * end;
    const reveal = g.getBoundingClientRect().top + g.clientHeight * (0.35 + 0.5 * Math.min(1, (now - t0) / 900));
    for (const f of g.querySelectorAll('${FACE}:not(.__on)')) if (f.getBoundingClientRect().top < reveal) f.classList.add('__on');
    if (u < 1) requestAnimationFrame(tick); else done(g.querySelectorAll('${FACE}').length);
  })(t0);
})`;

const r = await session();
await r.go(`/library/chapter?slug=${slug}&chapter=${n}&stage=castId`, 3000);
await r.c.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim().startsWith('All panels'))?.click()`);
await sleep(2000);
console.log("grid", await r.c.evaluate(STAGE));
await r.c.evaluate(`__grid.scrollTop = 0`);
await r.move(1250, 700, 50);
await sleep(700);

await r.start(OUT + (REHEARSE ? "/frames3r" : "/frames3"));
await sleep(1100);
if (!REHEARSE) {
  const btn = await r.find("button", /^Identify cast$/);
  await r.zoom(1.4, btn.x - 150, btn.y - 220);
  await r.click("button", /^Identify cast$/, { ms: 900, after: 300 });
  r.speed(8);
  await r.zoom(1, 960, 540, 300);
  await r.waitFor(`${runs}.then(n => n > 0)`, 15000).catch(() => {});
  await r.waitFor(`${runs}.then(n => n === 0)`, 600000);
  await r.waitFor(`document.querySelectorAll('${FACE}').length > 3`, 30000);
  await r.c.evaluate(STAGE);
  await r.c.evaluate(`__grid.scrollTop = 0`);
  r.speed(1);
  await sleep(500);
}
// close on the grid, faces and names pop in as it scrolls
await r.move(1200, 760, 600);
await r.zoom(1.3, 790, 560);
console.log("faces", await r.c.evaluate(SWEEP));
await sleep(700);
// one name up close
const tag = JSON.parse(await r.c.evaluate(`JSON.stringify((() => { const t = [...__grid.querySelectorAll('${FACE} span')].find(s => { const b = s.getBoundingClientRect(); return b.top > 250 && b.bottom < 950; }); if (!t) return null; const b = t.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y } })())`));
if (tag) {
  await r.zoom(1.9, tag.x, tag.y - 80);
  await r.move(tag.x + 40, tag.y + 30, 700);
  await sleep(1500);
}
await r.zoom(1);
await sleep(1500);
console.log(await r.stop(OUT + (REHEARSE ? "/rehearsal-cast.mp4" : "/step-3-cast.mp4")));
await r.c.evaluate(`__grid.classList.remove('__hideFaces')`);
await r.done();
