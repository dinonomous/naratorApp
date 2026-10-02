import { session, sleep } from "./rec.mjs";
import fs from "fs";
const [path, tab, out] = process.argv.slice(2);
const r = await session();
await r.go(path, 3500);
await r.c.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim().startsWith(${JSON.stringify(tab)}))?.click()`);
await sleep(2500);
fs.writeFileSync(out, Buffer.from((await r.c.send("Page.captureScreenshot", { format: "jpeg", quality: 55 })).data, "base64"));
await r.done();
