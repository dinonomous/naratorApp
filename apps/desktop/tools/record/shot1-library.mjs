// Step 1: Library -> Browse -> MangaDex -> search -> open series -> register all chapters -> Open series.
import { session, sleep } from "./rec.mjs";
const OUT = process.env.REC_OUT;
const imgs = `[...document.images].every(i => i.complete)`;
const r = await session();

// off camera: source picker back to Webtoons, then settle on Library
await r.go("/browse");
await r.waitFor(`document.body.innerText.includes('Popular on')`);
if (await r.c.evaluate(`!!__rec.find('[role=combobox]', /MangaDex/)`)) {
  await r.c.evaluate(`document.querySelector('[role=combobox]').click()`);
  await sleep(500);
  await r.c.evaluate(`[...document.querySelectorAll('[role=option]')].find(o => o.innerText.includes('Webtoons')).click()`);
  await r.waitFor(`document.body.innerText.includes('Popular on Webtoons')`);
}
await r.go("/home");
await r.waitFor(`document.body.innerText.includes('Return of the Mad Demon') && ${imgs}`);
await r.move(1150, 720, 50);
await sleep(800);

await r.start(OUT + "/frames1");
await sleep(1100);
await r.click("a", /^Browse$/, { ms: 900, after: 300 });
await r.waitFor(`document.body.innerText.includes('Popular on Webtoons') && ${imgs}`);
await sleep(700);

const combo = await r.find("[role=combobox]", /Webtoons/);
await r.zoom(1.6, combo.x + 330, combo.y + 110);
await r.click("[role=combobox]", /Webtoons/, { after: 650 });
await r.click("[role=option]", /^MangaDex$/, { ms: 450, after: 900 });
await r.click("input", /Search MangaDex/, { ms: 600, after: 200 });
await r.type("eminence in shadow");
await sleep(300);
await r.key("Enter");
await r.waitFor(`!!__rec.find('button', /^Kage no Jitsuryokusha ni Naritakute!$/) && ${imgs}`);
await r.zoom(1);
await sleep(400);
await r.click("button", /^Kage no Jitsuryokusha ni Naritakute!$/, { ms: 850, after: 200 });
await r.waitFor(`document.body.innerText.includes('All 95 chapters') && ${imgs}`);
await sleep(900);

const tab = await r.find("button,[role=tab]", /^New series$/);
await r.zoom(1.6, tab.x - 80, tab.y + 110);
await r.click("button,[role=tab]", /^New series$/, { after: 700 });
await r.click("button", /^Create and use$/, { ms: 550, after: 1200 });
const all = await r.find("label", /^All 95 chapters$/);
await r.zoom(1.6, all.x + 420, all.y + 200);
await r.click("label", /^All 95 chapters$/, { ms: 900, after: 700 });
const reg = await r.find("button", /^Register 95 chapters$/);
await r.zoom(1.6, reg.x - 160, reg.y - 40);
await r.click("button", /^Register 95 chapters$/, { ms: 900, after: 400 });
await r.waitFor(`!!__rec.find('button', /^Open series$/)`, 90000);
const open = await r.find("button", /^Open series$/);
await r.zoom(1.6, open.x - 180, open.y - 140);
await sleep(700);
await r.click("button", /^Open series$/, { ms: 700, after: 300 });
await r.zoom(1);
await r.waitFor(`document.body.innerText.includes('Sync chapters')`);
await sleep(1800);
console.log(await r.stop(OUT + "/step-1-library.mp4"));
await r.done();
