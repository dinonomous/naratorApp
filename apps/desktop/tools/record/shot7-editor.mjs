// The editor (always dark): play the preview, select a clip, scrub, look at
// the sound tracks. Read-only: nothing is changed or saved.
import { session, sleep } from "./rec.mjs";
const OUT = process.env.REC_OUT;
const [slug, n] = [process.env.SLUG ?? "the-mafia-nanny-legacy", process.env.CH ?? "24"];
const click = async (r, x, y) => {
  await r.move(x, y, 700);
  await sleep(120);
  await r.c.evaluate(`__rec.ripple(${x}, ${y})`);
  for (const type of ["mousePressed", "mouseReleased"]) await r.c.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  await sleep(350);
};
// a leaf element's centre by exact text, e.g. a clip's "#4" label
const leaf = (r, text) => r.c.evaluate(`JSON.stringify((() => { const e = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent.trim() === ${JSON.stringify(text)} && e.getClientRects().length); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } })())`).then(JSON.parse);

const r = await session();
try {
  await r.go(`/library/editor?slug=${slug}&chapter=${n}`, 3500);
  await r.waitFor(`!!__rec.find('button', /^Play$/)`);
  await sleep(1500);
  await r.move(1300, 700, 50);
  await sleep(500);

  await r.start(OUT + "/frames7");
  await sleep(1000);
  // play, close on the preview
  const play = await r.find("button", /^Play$/);
  await r.zoom(1.35, 1310, 420);
  await r.click("button", /^Play$/, { ms: 800, after: 200 });
  await r.move(1500, 560, 1200);
  await sleep(2200);
  await r.click("button", /^Pause$/, { ms: 700, after: 300 });
  // the timeline: select a clip, show the Inspector
  await r.zoom(1.45, 1180, 900);
  const c4 = (await leaf(r, "#4")) ?? { x: 1130, y: 870 };
  await click(r, c4.x + 60, c4.y + 10);
  await sleep(600);
  // scrub ahead on the ruler, then the sound tracks
  await r.zoom(1.45, 1200, 900);
  const ruler = (await leaf(r, "0:20.0")) ?? { x: 1267, y: 826 };
  await click(r, ruler.x, ruler.y + 4);
  await sleep(900);
  const s1 = (await leaf(r, "shelter.mp3")) ?? { x: 690, y: 966 };
  await r.zoom(1.6, s1.x + 380, s1.y + 20);
  await r.move(s1.x + 260, s1.y + 4, 900);
  await sleep(700);
  await r.move(s1.x + 200, s1.y + 44, 700);
  await sleep(1200);
  await r.zoom(1);
  await sleep(1500);
  console.log(await r.stop(OUT + "/editor.mp4"));
  void play;
} finally {
  await r.done();
}
