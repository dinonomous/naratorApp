// Records the live dev app for the homepage: real mouse events over CDP, an overlay cursor
// (screencasts don't include the OS one), frames captured at 2x. Zoom and speed-ups are logged
// as timed events and applied afterwards by render.py, so zoomed text stays sharp and the
// app's own layout (popovers, portals) is never touched.
import { connect } from "./cdp.mjs";
import fs from "fs";
import { execFileSync } from "child_process";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const W = 1920, H = 1080;
// The dev window carries a ~1.095 zoom factor; this override lays the page out at exactly 1920x1080 CSS px.
const PHYS = { width: 2103, height: 1183 };

const OVERLAY = `(() => {
  if (window.__rec) return;
  const st = document.createElement('style');
  st.textContent = \`
    nextjs-portal, [data-nextjs-toast], #__next-build-watcher { display: none !important; }
    #__cur { position: fixed; left: 0; top: 0; width: 30px; height: 30px; z-index: 2147483647; pointer-events: none;
             filter: drop-shadow(0 2px 3px rgba(0,0,0,.35)); }
    #__ripple { position: fixed; z-index: 2147483646; pointer-events: none; width: 44px; height: 44px; margin: -22px 0 0 -22px;
                border-radius: 50%; background: rgba(210,71,42,.35); transform: scale(0); opacity: 0; }
    #__ripple.on { animation: __rp 450ms ease-out; }
    @keyframes __rp { 0% { transform: scale(.2); opacity: 1 } 100% { transform: scale(1.4); opacity: 0 } }\`;
  document.documentElement.appendChild(st);
  const cur = document.createElement('div'); cur.id = '__cur';
  cur.innerHTML = '<svg viewBox="0 0 24 24" width="30" height="30"><path d="M5 2.5v17.2l4.6-4.4 2.9 6.6 2.9-1.3-2.9-6.5H19L5 2.5z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  const rp = document.createElement('div'); rp.id = '__ripple';
  document.documentElement.append(rp, cur);
  const place = (x, y) => { cur.style.transform = 'translate(' + (x - 7) + 'px,' + (y - 3) + 'px)'; };
  addEventListener('mousemove', (e) => place(e.clientX, e.clientY), true);
  window.__rec = {
    place,
    ripple(x, y) { rp.classList.remove('on'); rp.style.left = x + 'px'; rp.style.top = y + 'px'; void rp.offsetWidth; rp.classList.add('on'); },
    // the smallest visible element whose text matches, so a label beats the card around it
    find(sel, re) {
      const area = (e) => { const r = e.getBoundingClientRect(); return r.width * r.height; };
      const el = [...document.querySelectorAll(sel)]
        .filter((e) => e.getClientRects().length && area(e) > 0 && re.test((e.innerText || e.placeholder || e.getAttribute('aria-label') || '').trim()))
        .sort((a, b) => area(a) - area(b))[0];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, top: r.top, left: r.left };
    },
  };
})()`;

export async function session() {
  const c = await connect();
  await c.send("Emulation.setDeviceMetricsOverride", { ...PHYS, deviceScaleFactor: 1.25, mobile: false });
  // a failed take must not leave the user's window stuck at the recording size
  const restore = () => c.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
  process.on("uncaughtException", async (e) => { console.error(e); await restore(); process.exit(1); });
  process.on("unhandledRejection", async (e) => { console.error(e); await restore(); process.exit(1); });
  await c.send("Page.enable");
  // a covered or unfocused window paints at ~1 fps; keep it painting at full rate
  await c.send("Page.bringToFront");
  await c.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  let pos = { x: W / 2, y: H * 0.6 };
  const frames = [];
  const events = []; // {t, kind: 'start'|'end'} | {t, kind: 'zoom', s, x, y} | {t, kind: 'speed', rate}
  let dir = null;
  const now = () => Date.now() / 1000;

  c.on((m) => {
    if (m.method !== "Page.screencastFrame") return;
    const { data, metadata, sessionId } = m.params;
    c.send("Page.screencastFrameAck", { sessionId });
    if (!dir) return;
    const f = `${dir}/${String(frames.length).padStart(5, "0")}.jpg`;
    fs.writeFileSync(f, Buffer.from(data, "base64"));
    frames.push({ f, t: metadata.timestamp });
  });

  const api = {
    c,
    async overlay() {
      await c.evaluate(OVERLAY);
      await c.evaluate(`__rec.place(${pos.x}, ${pos.y})`);
    },
    async go(path, settle = 1500) {
      await c.evaluate(`window.next.router.push(${JSON.stringify(path)})`);
      await sleep(settle);
      await api.overlay();
    },
    async waitFor(expr, timeout = 20000) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        if (await c.evaluate(`${OVERLAY}; ${expr}`).catch(() => false)) return;
        await sleep(150);
      }
      throw new Error("timeout waiting for " + expr);
    },
    async find(sel, re, timeout = 15000) {
      const expr = `${OVERLAY}; JSON.stringify(__rec.find(${JSON.stringify(sel)}, ${re}))`;
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const r = JSON.parse(await c.evaluate(expr));
        if (r) return r;
        await sleep(150);
      }
      throw new Error(`not found: ${sel} ${re}`);
    },
    /** eased glide to (x, y) with a slight arc, real mousemove events all the way */
    async move(x, y, ms = 650) {
      const from = { ...pos }, steps = Math.max(8, Math.round(ms / 16));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        const arc = Math.sin(Math.PI * t) * Math.min(40, Math.hypot(x - from.x, y - from.y) * 0.08);
        pos = { x: from.x + (x - from.x) * e, y: from.y + (y - from.y) * e - arc };
        await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pos.x, y: pos.y });
        await sleep(16);
      }
      pos = { x, y };
    },
    async click(sel, re, { ms = 650, after = 350 } = {}) {
      const r = await api.find(sel, re);
      await api.move(r.x, r.y, ms);
      await sleep(120);
      await c.evaluate(`${OVERLAY}; __rec.ripple(${r.x}, ${r.y})`);
      await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: r.y, button: "left", clickCount: 1 });
      await sleep(70);
      await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x, y: r.y, button: "left", clickCount: 1 });
      await sleep(after);
      return r;
    },
    async wheel(dy, x = pos.x, y = pos.y, steps = 12) {
      for (let i = 0; i < steps; i++) {
        await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: dy / steps });
        await sleep(30);
      }
    },
    async type(text, perChar = 65) {
      for (const ch of text) {
        await c.send("Input.insertText", { text: ch });
        await sleep(perChar + Math.random() * 40);
      }
    },
    async key(key, code = key, keyCode = 13) {
      for (const type of ["keyDown", "keyUp"]) await c.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: keyCode });
    },
    /** zoom (applied in post) on a page point in CSS px; s=1 zooms out */
    async zoom(s, x = W / 2, y = H / 2, settle = 950) {
      events.push({ t: now(), kind: "zoom", s, x, y });
      await sleep(settle);
    },
    /** from now on, play the footage this many times faster (1 = real time) */
    speed(rate) {
      events.push({ t: now(), kind: "speed", rate });
    },
    async start(outDir) {
      dir = outDir;
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      events.length = 0;
      events.push({ t: now(), kind: "start" });
      await c.send("Page.startScreencast", { format: "jpeg", quality: 90, maxWidth: W * 2, maxHeight: H * 2, everyNthFrame: 1 });
    },
    async stop(outFile) {
      await sleep(200);
      await c.send("Page.stopScreencast");
      events.push({ t: now(), kind: "end" });
      const d = dir;
      dir = null;
      fs.writeFileSync(`${d}/timeline.json`, JSON.stringify({ frames, events }));
      execFileSync("python3", [new URL("./render.py", import.meta.url).pathname, `${d}/timeline.json`, outFile], { stdio: "inherit" });
      const n = frames.length, span = frames.at(-1).t - frames[0].t;
      frames.length = 0;
      return { frames: n, seconds: span.toFixed(1), fps: (n / span).toFixed(1) };
    },
    async done() {
      await c.evaluate(`document.getElementById('__cur')?.remove()`).catch(() => {});
      await c.send("Emulation.clearDeviceMetricsOverride");
      await c.send("Emulation.setFocusEmulationEnabled", { enabled: false });
      c.close();
    },
  };
  return api;
}
