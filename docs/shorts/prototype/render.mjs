// Stage 2: 1080x1920 shots (blur fill + moving panel), word-pop captions (ASS/libass), SFX, music bed,
// watermark, loudness. Reads build/voice.json from voice.mjs.
import { createRequire } from "module";
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { LINES } from "./lines.mjs";

const DESKTOP = "/home/dineshwar/Documents/GitHub/naratorApp/apps/desktop";
const require = createRequire(DESKTOP + "/package.json");
const sharp = require("sharp");
const HERE = path.dirname(new URL(import.meta.url).pathname);
const B = path.join(HERE, "build");
const STORAGE = "/home/dineshwar/.config/my-nextron-app (development)/storage";
const data = JSON.parse(
  fs.readFileSync(
    process.env.SHORT_DATA ?? path.join(HERE, "../ch1_data.json"),
    "utf8",
  ),
);
const voice = JSON.parse(fs.readFileSync(path.join(B, "voice.json"), "utf8"));
const W = 1080,
  H = 1920,
  FPS = 30,
  GAP = 0.12;
const ff = (args) =>
  execFileSync(
    "ffmpeg",
    ["-y", "-hide_banner", "-loglevel", "error", ...args],
    { stdio: "inherit" },
  );
for (const d of ["shots", "layers", "sfx"])
  fs.mkdirSync(path.join(B, d), { recursive: true });

// ── timeline ──
let t = 0;
const lines = LINES.map((l, i) => {
  const v = voice[i];
  const start = t;
  t += v.dur + (l.tail ?? GAP);
  return {
    ...l,
    start,
    dur: v.dur,
    words: v.words.map((w) => ({
      ...w,
      start: start + w.start,
      end: start + w.end,
    })),
  };
});
const TOTAL = t;
const shots = lines.flatMap((l) =>
  l.shots.map((s) => ({
    ...s,
    start: s.at === 0 ? l.start : l.words[s.at].start,
  })),
);
shots.forEach((s, i) => {
  s.end = i + 1 < shots.length ? shots[i + 1].start : TOTAL;
});
const toF = (x) => Math.round(x * FPS);
console.log(`total ${TOTAL.toFixed(2)}s, ${shots.length} shots`);

// ── layers ──
async function layers(s, i) {
  const src = path.join(B, "panels", `p${s.p}.png`);
  const meta = await sharp(src).metadata();
  const top = Math.round((s.crop?.top ?? 0) * meta.height);
  const bot = Math.round((s.crop?.bottom ?? 1) * meta.height);
  const crop = sharp(src).extract({
    left: 0,
    top,
    width: meta.width,
    height: bot - top,
  });
  const buf = await crop.png().toBuffer();
  const bg = path.join(B, "layers", `bg${i}.png`),
    fg = path.join(B, "layers", `fg${i}.png`);
  await sharp(buf)
    .resize(W, H, { fit: "cover" })
    .blur(40)
    .linear(0.42, 0)
    .png()
    .toFile(bg);
  const fgW = Math.round(W * 1.16); // headroom so zooms downscale instead of upscaling per frame
  const info = await sharp(buf)
    .resize(fgW, null, { kernel: "lanczos3" })
    .png()
    .toFile(fg);
  return { bg, fg, fgW, fgH: info.height };
}

const ease = (p) => `((${p})*(${p})*(3-2*(${p})))`;
async function renderShot(s, i) {
  const L = await layers(s, i);
  const frames = toF(s.end) - toF(s.start);
  const d = (frames / FPS).toFixed(4);
  const baseH = (L.fgH * W) / L.fgW; // panel height at frame width
  const p = `min(t/${d},1)`;
  const shakeX = s.shake ? "+16*sin(2*PI*t*13)*exp(-6*t)" : "";
  const shakeY = s.shake ? "+12*cos(2*PI*t*11)*exp(-6*t)" : "";
  let filt;
  const tall = baseH > H * 1.02;
  if ((s.motion === "down" || s.motion === "up") && tall) {
    // ride the tall panel at frame width, top→bottom (or bottom→top)
    const [a, b] = s.motion === "down" ? [0, H - baseH] : [H - baseH, 0];
    filt = `[1:v]scale=${W}:-2[f];[0:v][f]overlay=x='0${shakeX}':y='${a}+(${b - a})*${ease(p)}${shakeY}':eval=frame`;
  } else {
    const z = {
      snap: `(1+0.12*(1-pow(1-min(t/0.35,1),2))+0.03*${p})`,
      push: `(1+0.08*${ease(p)})`,
      pull: `(1.10-0.10*${ease(p)})`,
      hold: `(1+0.02*${p})`,
      down: `(1+0.06*${ease(p)})`,
      up: `(1+0.06*${ease(p)})`,
    }[s.motion];
    const w = `(${W}*${z})`,
      h = `(${baseH.toFixed(2)}*${z})`;
    filt =
      `[1:v]scale=w='trunc(${w}/2)*2':h='trunc(${h}/2)*2':eval=frame:flags=lanczos[f];` +
      `[0:v][f]overlay=x='(${W}-w)/2${shakeX}':y='(${H}-h)/2${shakeY}':eval=frame`;
  }
  if (s.flash) filt += `,fade=t=in:st=0:d=0.22:color=white`;
  filt += ",format=yuv420p[v]";
  const out = path.join(B, "shots", `s${String(i).padStart(2, "0")}.mp4`);
  ff([
    "-loop",
    "1",
    "-framerate",
    String(FPS),
    "-i",
    L.bg,
    "-loop",
    "1",
    "-framerate",
    String(FPS),
    "-i",
    L.fg,
    "-filter_complex",
    filt,
    "-map",
    "[v]",
    "-frames:v",
    String(frames),
    "-r",
    String(FPS),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "17",
    out,
  ]);
  return out;
}

const shotFiles = [];
for (const [i, s] of shots.entries()) shotFiles.push(await renderShot(s, i));
fs.writeFileSync(
  path.join(B, "shots.txt"),
  shotFiles.map((f) => `file '${f}'`).join("\n"),
);
ff([
  "-f",
  "concat",
  "-safe",
  "0",
  "-i",
  path.join(B, "shots.txt"),
  "-c",
  "copy",
  path.join(B, "video.mp4"),
]);
console.log("video done");

// ── SFX (synthesized: no downloads) ──
const SFX = {
  boom: `aevalsrc='0.9*sin(2*PI*(70-40*t)*t)*exp(-3.5*t)+0.25*(random(0)-0.5)*exp(-12*t)':s=48000:d=1.4`,
  thud: `aevalsrc='0.8*sin(2*PI*(55-20*t)*t)*exp(-7*t)':s=48000:d=0.6`,
  whoosh: `anoisesrc=d=0.45:c=pink:a=0.5:r=48000,highpass=f=500,lowpass=f=6000,afade=t=in:d=0.2,afade=t=out:st=0.2:d=0.25`,
  riser: `anoisesrc=d=1.6:c=white:a=0.25:r=48000,highpass=f=1500,afade=t=in:d=1.5:curve=exp,afade=t=out:st=1.5:d=0.1`,
  chime: `aevalsrc='0.25*(sin(2*PI*1318*t)+0.7*sin(2*PI*1975*t))*exp(-4*t)':s=48000:d=1.2`,
  sting: `aevalsrc='0.35*(sin(2*PI*220*t)+sin(2*PI*233*t)+0.5*sin(2*PI*440*t))*exp(-2.5*t)':s=48000:d=1.6`,
  splash: `anoisesrc=d=0.7:c=brown:a=0.8:r=48000,lowpass=f=1800,afade=t=in:d=0.03,afade=t=out:st=0.1:d=0.6`,
  buzz: `aevalsrc='0.22*sgn(sin(2*PI*110*t))*(lt(t,0.18)+between(t,0.26,0.44))':s=48000:d=0.5`,
  heartbeat: `aevalsrc='0.9*sin(2*PI*50*t)*exp(-14*t)+0.8*sin(2*PI*48*(t-0.28))*exp(-14*(t-0.28))*gte(t,0.28)':s=48000:d=0.9`,
  pop: `aevalsrc='0.4*sin(2*PI*(900-700*t*4)*t)*exp(-18*t)':s=48000:d=0.3`,
};
for (const [k, src] of Object.entries(SFX))
  ff(["-f", "lavfi", "-i", src, "-ac", "2", path.join(B, "sfx", `${k}.wav`)]);
const sfxEvents = lines.flatMap((l) =>
  l.sfx.map((x) => ({
    k: x.k,
    t:
      l.words[x.at].start -
      (x.k === "riser" ? 1.4 : x.k === "whoosh" ? 0.15 : 0),
  })),
);

// ── narration + sfx mix ──
const inputs = [],
  parts = [];
lines.forEach((l, i) => {
  inputs.push("-i", path.join(B, "voice", `l${i}.wav`));
  parts.push(
    `[${i}:a]aresample=48000,pan=stereo|c0=c0|c1=c0,adelay=${Math.round(l.start * 1000)}:all=1[n${i}]`,
  );
});
const n = lines.length;
sfxEvents.forEach((e, j) => {
  inputs.push("-i", path.join(B, "sfx", `${e.k}.wav`));
  parts.push(
    `[${n + j}:a]volume=0.55,adelay=${Math.round(Math.max(0, e.t) * 1000)}:all=1[x${j}]`,
  );
});
const labels = [
  ...lines.map((_, i) => `[n${i}]`),
  ...sfxEvents.map((_, j) => `[x${j}]`),
].join("");
ff([
  ...inputs,
  "-filter_complex",
  `${parts.join(";")};${labels}amix=inputs=${n + sfxEvents.length}:normalize=0:duration=longest,apad=whole_dur=${TOTAL.toFixed(3)}[a]`,
  "-map",
  "[a]",
  "-t",
  TOTAL.toFixed(3),
  path.join(B, "voice_sfx.wav"),
]);

// ── music bed: placeholder from the library (Reawakening.mp3); silent for "It's not yet time!" ──
const mus = data.mus.find((m) => m.rel_path.includes("5b6918fb"));
const darkAt = lines.find((l) => l.music === "dark").start;
const cutLine = lines.find((l) => l.musicCutAt !== undefined);
const cutA = cutLine.words[cutLine.musicCutAt].start - 0.1,
  cutB = cutLine.start + cutLine.dur + 0.15;
const vol = `if(between(t,${cutA.toFixed(2)},${cutB.toFixed(2)}),0,if(gte(t,${darkAt.toFixed(2)}),0.30,0.20))`;
ff([
  "-ss",
  String(mus.lead_in_seconds),
  "-i",
  path.join(STORAGE, mus.rel_path),
  "-i",
  path.join(B, "voice_sfx.wav"),
  "-filter_complex",
  `[0:a]aresample=48000,volume='${vol}':eval=frame,afade=t=out:st=${(TOTAL - 1.8).toFixed(2)}:d=1.8,atrim=0:${TOTAL.toFixed(3)}[m];` +
    `[1:a][m]amix=inputs=2:normalize=0:duration=first,loudnorm=I=-14:TP=-1.5:LRA=11[a]`,
  "-map",
  "[a]",
  "-ar",
  "48000",
  path.join(B, "mix_music.wav"),
]);
ff([
  "-i",
  path.join(B, "voice_sfx.wav"),
  "-af",
  "loudnorm=I=-14:TP=-1.5:LRA=11",
  "-ar",
  "48000",
  path.join(B, "mix_nomusic.wav"),
]);

// ── captions (ASS): 1–3 words a pop, active word yellow, key words red ──
const ts = (x) => {
  const c = Math.max(0, Math.round(x * 100));
  const h = Math.floor(c / 360000),
    m = Math.floor(c / 6000) % 60,
    s = Math.floor(c / 100) % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c % 100).padStart(2, "0")}`;
};
const YELLOW = "&H0000E5FF&",
  RED = "&H003838FF&",
  WHITE = "&H00FFFFFF&";
const events = [];
for (const l of lines) {
  const red = new Set((l.red ?? []).map((w) => w.replace(/[^A-Z']/g, "")));
  const chunks = [];
  let cur = [];
  for (const w of l.words) {
    cur.push(w);
    const len = cur.map((x) => x.word).join(" ").length;
    if (cur.length >= 3 || /[.,!?]$/.test(w.word) || len > 14) {
      chunks.push(cur);
      cur = [];
    }
  }
  if (cur.length) chunks.push(cur);
  chunks.forEach((c, ci) => {
    const cEnd =
      ci + 1 < chunks.length ? chunks[ci + 1][0].start : l.start + l.dur + 0.1;
    const text = c.map((x) => x.word.toUpperCase());
    const fs = Math.min(128, Math.floor(1900 / text.join(" ").length));
    c.forEach((w, wi) => {
      const a = wi === 0 ? (ci === 0 ? l.start : c[0].start) : w.start;
      const b = wi + 1 < c.length ? c[wi + 1].start : cEnd;
      const body = text
        .map((x, k) => {
          const isRed = red.has(x.replace(/[^A-Z']/g, ""));
          const col = isRed ? RED : k === wi ? YELLOW : WHITE;
          return `{\\c${col}}${x}`;
        })
        .join(" ");
      const pop =
        wi === 0 ? "\\fscx72\\fscy72\\t(0,90,\\fscx100\\fscy100)" : "";
      events.push(
        `Dialogue: 0,${ts(a)},${ts(b)},Cap,,0,0,0,,{\\an5\\pos(540,${l.capY ?? 1190})\\fs${fs}${pop}}${body}`,
      );
    });
  });
}
const ass = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,Liberation Sans Narrow,120,&H00FFFFFF,&H00FFFFFF,&H00000000,&H90000000,-1,0,0,0,100,100,1,0,1,10,6,5,40,40,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join("\n")}
`;
fs.writeFileSync(path.join(B, "captions.ass"), ass);

// ── final: captions + watermark + audio ──
const wm = path.join(STORAGE, data.wm.rel_path);
const vf = `[0:v]ass=${path.join(B, "captions.ass")}[c];[2:v]scale=150:-1,format=rgba,colorchannelmixer=aa=0.6[w];[c][w]overlay=W-w-40:70,format=yuv420p[v]`;
for (const [name, audio] of [
  ["short01_rv_music.mp4", "mix_music.wav"],
  ["short01_rv_voice_only.mp4", "mix_nomusic.wav"],
]) {
  ff([
    "-i",
    path.join(B, "video.mp4"),
    "-i",
    path.join(B, audio),
    "-i",
    wm,
    "-filter_complex",
    vf,
    "-map",
    "[v]",
    "-map",
    "1:a",
    "-c:v",
    "libx264",
    "-preset",
    "medium",
    "-crf",
    "18",
    "-profile:v",
    "high",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-shortest",
    "-movflags",
    "+faststart",
    path.join(HERE, name),
  ]);
  console.log("wrote", name);
}
