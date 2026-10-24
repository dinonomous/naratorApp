// Step 2: a pulled, never-chunked chapter -> Detect panels, live. The detection wait is cut
// down (the UI is frozen during it anyway); then a scan line sweeps the strip and each REAL
// detected box pops in as the line passes it. The reveal is recording-only CSS, the app is untouched.
import { session, sleep } from './rec.mjs'
const OUT = process.env.REC_OUT
const [slug, n] = [process.env.SLUG ?? 'the-mafia-nanny-legacy', process.env.CH ?? '43']
const runs = `window.trpc.pipeline.activeRuns.query().then(r => r.length)`
const SWEEP_MS = 5200

// the strip's scroll container, its content shrunk so several panels fit, boxes hidden until revealed
const STAGE = `(() => {
  const sc = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 500 && getComputedStyle(e).overflowY !== 'visible').sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
  const wrap = document.querySelector('[aria-label="Chapter image with panel boxes"]'); // the canvas renders the strip in virtualized bands
  window.__sc = sc; window.__wrap = wrap;
  wrap.style.width = '60%'; wrap.style.margin = '0 auto';
  if (!document.getElementById('__scanCss')) {
    const st = document.createElement('style'); st.id = '__scanCss';
    st.textContent = \`
      .__hideBoxes .absolute.transition-colors { opacity: 0; transform: scale(.94); }
      .__hideBoxes .absolute.transition-colors.__on { opacity: 1; transform: none; transition: opacity .3s, transform .5s cubic-bezier(.2,1.5,.4,1);
        animation: __glow 1100ms ease-out forwards; }
      @keyframes __glow { 0% { outline: 4px solid rgba(210,71,42,1); box-shadow: 0 0 22px 6px rgba(210,71,42,.6), inset 0 0 0 9999px rgba(210,71,42,.25); }
                         100% { outline: 4px solid rgba(210,71,42,0); box-shadow: 0 0 0 0 rgba(210,71,42,0), inset 0 0 0 9999px rgba(210,71,42,0); } }
      #__scan { position: absolute; left: -2%; width: 104%; height: 0; z-index: 50; pointer-events: none; }
      #__scan::before { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 260px;
        background: linear-gradient(to bottom, rgba(210,71,42,0), rgba(210,71,42,.16)); }
      #__scan::after { content: ''; position: absolute; left: 0; right: 0; top: -3px; height: 6px; border-radius: 3px;
        background: #d2472a; box-shadow: 0 0 18px 6px rgba(210,71,42,.55); }\`;
    document.head.appendChild(st);
  }
  wrap.classList.add('__hideBoxes');
  return [sc.scrollHeight, sc.clientHeight];
})()`

// sweep: scroll the strip and move the scan line down it, revealing boxes the line has passed
const SWEEP = `new Promise((done) => {
  const sc = __sc, wrap = __wrap;
  let line = document.getElementById('__scan');
  if (!line) { line = document.createElement('div'); line.id = '__scan'; wrap.appendChild(line); }
  const boxes = [...wrap.querySelectorAll('.absolute.transition-colors')];
  const contentH = wrap.getBoundingClientRect().height;
  const end = Math.min(contentH, sc.clientHeight * 3.4);              // sweep ~3 screens of strip
  const t0 = performance.now();
  const ease = (u) => (u < .5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2);
  (function tick(now) {
    const u = Math.min(1, (now - t0) / ${SWEEP_MS}), y = ease(u) * end;
    line.style.top = y + 'px';
    sc.scrollTop = Math.max(0, y - sc.clientHeight * 0.62);
    for (const b of boxes) if (!b.classList.contains('__on') && b.offsetTop + 30 < y) b.classList.add('__on');
    if (u < 1) requestAnimationFrame(tick); else { line.style.transition = 'opacity .5s'; line.style.opacity = 0; done(boxes.length); }
  })(t0);
})`

const r = await session()
await r.go(`/library/chapter?slug=${slug}&chapter=${n}&stage=chunk`, 3000)
await r.c.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Canvas')?.click()`)
await sleep(1200)
await r.waitFor(`!!__rec.find('button', /^Detect panels$/) && [...document.images].every(i => i.complete)`)
console.log('strip', await r.c.evaluate(STAGE))
await r.move(1250, 640, 50)
await sleep(700)

await r.start(OUT + '/frames2')
await sleep(1100)
const btn = await r.find('button', /^Detect panels$/)
await r.zoom(1.4, btn.x - 150, btn.y - 230)
await r.click('button', /^Detect panels$/, { ms: 900, after: 300 })
r.speed(8)
await r.zoom(1, 960, 540, 300)
await r.waitFor(`${runs}.then(n => n > 0)`, 15000).catch(() => {})
await r.waitFor(`${runs}.then(n => n === 0)`, 300000)
await r.waitFor(`document.querySelectorAll('.__hideBoxes .absolute.transition-colors').length > 3`, 20000)
await r.c.evaluate(STAGE) // re-apply in case the view re-rendered
r.speed(1)
await sleep(400)
// tight on the strip column, then the sweep
const col = JSON.parse(
  await r.c.evaluate(
    `JSON.stringify((() => { const b = __sc.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } })())`,
  ),
)
await r.move(col.x + 260, col.y + 200, 600)
await r.zoom(1.6, col.x + 40, col.y)
console.log('boxes', await r.c.evaluate(SWEEP))
await sleep(900)
// the count, then wide
const count = await r.find('*', /^\d+ panels$/)
await r.zoom(1.5, count.x + 120, count.y + 160)
await r.move(count.x + 30, count.y + 40, 700)
await sleep(1300)
await r.zoom(1)
await sleep(1500)
console.log(await r.stop(OUT + '/step-2-panels.mp4'))
await r.c.evaluate(`__wrap.style.width = ''; __wrap.classList.remove('__hideBoxes'); document.getElementById('__scan')?.remove()`)
await r.done()
