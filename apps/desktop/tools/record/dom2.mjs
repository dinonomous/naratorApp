import { session, sleep } from "./rec.mjs";
import fs from "fs";
const r = await session();
await r.go(`/library/chapter?slug=the-mafia-nanny-legacy&chapter=41&stage=chunk`, 3500);
await r.click("button", /^Chunk$/, { ms: 200, after: 2500 });
fs.writeFileSync(process.env.S + "/c41-chunk.jpg", Buffer.from((await r.c.send("Page.captureScreenshot", { format: "jpeg", quality: 50 })).data, "base64"));
await r.done();
