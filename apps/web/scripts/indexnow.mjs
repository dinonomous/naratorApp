// Tells Bing, Yandex and the other IndexNow engines that the site's pages changed. Run after a deploy that
// changes content: `pnpm -C apps/web indexnow`. The key file is public/<key>.txt.
const HOST = "narrator.dineshwar.me";
const KEY = "424cd23b55ea0f96e2bb6901701b1be5";

const sitemap = await (await fetch(`https://${HOST}/sitemap.xml`)).text();
const urlList = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const res = await fetch("https://api.indexnow.org/indexnow", {
  method: "POST",
  headers: { "Content-Type": "application/json; charset=utf-8" },
  body: JSON.stringify({ host: HOST, key: KEY, keyLocation: `https://${HOST}/${KEY}.txt`, urlList }),
});
console.log(`IndexNow: ${res.status} ${res.statusText} for ${urlList.length} URLs`);
if (!res.ok) process.exitCode = 1;
