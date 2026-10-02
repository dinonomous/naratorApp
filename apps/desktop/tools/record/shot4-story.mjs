// Step 4: a finished chapter's Narration view; its REAL lines type themselves out, as the
// writer produced them, while the view scrolls. Recording-only: textarea values are animated
// without focus (so nothing is saved) and every line is restored before the script exits.
import { session, sleep } from "./rec.mjs";
const OUT = process.env.REC_OUT;
const [slug, n] = [process.env.SLUG ?? "the-mafia-nanny-legacy", process.env.CH ?? "37"];
const LINES = 5;

const STAGE = `(() => {
  const tas = [...document.querySelectorAll('textarea')];
  window.__lines = tas.filter((t) => t.value.trim()).slice(0, ${LINES}).map((t) => ({ t, full: t.value, ph: t.placeholder }));
  window.__rows = tas.map((t) => t.closest('[class~="group/line"]') ?? t.parentElement);
  const rowOf = (t) => __rows[tas.indexOf(t)];
  for (const l of __lines) l.row = rowOf(l.t);
  window.__restore = () => { for (const l of __lines) { l.t.value = l.full; l.t.placeholder = l.ph; } for (const r of __rows) { r.style.opacity = ''; r.style.transition = ''; } };
  for (const r of __rows) r.style.opacity = '0';
  window.__text = [...document.querySelectorAll('*')].find((e) => e.className?.toString?.().includes('overflow-y-auto px-10'));
  for (const l of __lines) { l.t.value = ''; l.t.placeholder = ''; }
  __text.scrollTop = 0;
  return __lines.length;
})()`;

// type each line word by word; keep the line being written in the lower-middle of the view
const TYPE = `new Promise(async (done) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (const [k, l] of __lines.entries()) {
    l.row.style.transition = 'opacity .25s'; l.row.style.opacity = '1';
    const words = l.full.split(' ');
    for (let i = 1; i <= words.length; i++) {
      l.t.value = words.slice(0, i).join(' ');
      const want = l.t.getBoundingClientRect().top - __text.getBoundingClientRect().top + __text.scrollTop - __text.clientHeight * 0.45;
      __text.scrollTop += (Math.max(0, want) - __text.scrollTop) * 0.25;
      await sleep(55 + Math.random() * 35);
    }
    await sleep(260);
  }
  for (const r of __rows) { r.style.transition = 'opacity .6s'; r.style.opacity = '1'; }
  done();
})`;

const r = await session();
try {
  await r.go(`/library/chapter?slug=${slug}&chapter=${n}&stage=narration`, 3000);
  await r.waitFor(`document.querySelectorAll('textarea').length > ${LINES}`);
  await sleep(800);
  console.log("lines", await r.c.evaluate(STAGE));
  await r.move(1250, 760, 50);
  await sleep(600);

  await r.start(OUT + "/frames4");
  await sleep(1000);
  await r.zoom(1.35, 900, 560);
  await r.move(1180, 900, 900);
  await r.c.evaluate(TYPE);
  await sleep(900);
  await r.zoom(1);
  await sleep(1400);
  console.log(await r.stop(OUT + "/step-4-story.mp4"));
} finally {
  await r.c.evaluate(`window.__restore?.()`).catch(() => {});
  console.log("restored", await r.c.evaluate(`__lines.every(l => l.t.value === l.full)`).catch((e) => e.message));
  await r.done();
}
