// Stage 1: panel crops + Kokoro voice + parakeet word timings, using the app's own compiled workers.
import { createRequire } from "module";
import fs from "fs";
import path from "path";
import { LINES } from "./lines.mjs";

const DESKTOP = "/home/dineshwar/Documents/GitHub/naratorApp/apps/desktop";
const require = createRequire(DESKTOP + "/package.json");
const Piscina = require("piscina");
const sharp = require("sharp");
const { parseVocab, splitWords, encodeWords, wordTimings } = await import(
  DESKTOP + "/main/features/subtitles/align/tokenize.ts"
);
const { ctcAlign } = await import(
  DESKTOP + "/main/features/subtitles/align/ctc.ts"
);

const HERE = path.dirname(new URL(import.meta.url).pathname);
const OUT = path.join(HERE, "build");
const STORAGE = "/home/dineshwar/.config/my-nextron-app (development)/storage";
const MODELS = DESKTOP + "/resources/models";
const data = JSON.parse(fs.readFileSync(path.join(HERE, "data.json"), "utf8"));
fs.mkdirSync(path.join(OUT, "panels"), { recursive: true });
fs.mkdirSync(path.join(OUT, "voice"), { recursive: true });

// ── panel crops from the chapter strips (what shared/media/chapterImage.ts does) ──
async function cropPanel(pi) {
  const out = path.join(OUT, "panels", `p${pi}.png`);
  if (fs.existsSync(out)) return;
  const [ch, idx] = String(pi).split("_");
  const d = data.chapters[ch];
  const p = d.panels.find((x) => x.pi === +idx);
  const w = Math.round(p.x2 - p.x1),
    h = Math.round(p.y2 - p.y1);
  const parts = [];
  for (const s of d.strips) {
    const top = Math.max(p.y1, s.offset_y),
      bot = Math.min(p.y2, s.offset_y + s.height);
    if (bot <= top) continue;
    const buf = await sharp(path.join(STORAGE, s.rel_path))
      .extract({
        left: Math.round(p.x1),
        top: Math.round(top - s.offset_y),
        width: w,
        height: Math.round(bot - top),
      })
      .png()
      .toBuffer();
    parts.push({ input: buf, top: Math.round(top - p.y1), left: 0 });
  }
  const full = await sharp({
    create: { width: w, height: h, channels: 3, background: "#000" },
  })
    .composite(parts)
    .png()
    .toBuffer();
  const f = p.frame;
  const img = f
    ? sharp(full).extract({
        left: Math.round(f[0]),
        top: Math.round(f[1]),
        width: Math.round(f[2] - f[0]),
        height: Math.round(f[3] - f[1]),
      })
    : sharp(full);
  await img.png().toFile(out);
}
const panelIds = [
  ...new Set(
    LINES.flatMap((l) => l.shots.map((s) => s.p)).filter((p) => p !== "cover"),
  ),
];
for (const pi of panelIds) await cropPanel(pi);
console.log("panels", panelIds.length + 1);

// ── voice + alignment ──
const kokoro = new Piscina({
  filename: DESKTOP + "/app/ml/workers/kokoro.worker.js",
  workerData: {
    model: { path: MODELS + "/kokoro-v1.0.onnx" },
    voices: { path: MODELS + "/voices-v1.0.bin" },
    tuning: { providers: ["cpu"], intraOpNumThreads: 4 },
  },
  maxThreads: 1,
});
const aligner = new Piscina({
  filename: DESKTOP + "/app/ml/workers/align.worker.js",
  workerData: {
    model: { path: MODELS + "/aligner_en_int8.onnx" },
    tuning: { providers: ["cpu"], intraOpNumThreads: 4 },
  },
  maxThreads: 1,
});
const vocab = parseVocab(
  JSON.parse(
    fs.readFileSync(
      DESKTOP + "/main/features/subtitles/align/vocab.json",
      "utf8",
    ),
  ),
);

function wav(samples, rate) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + samples.length * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++)
    b.writeInt16LE(
      Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))),
      44 + i * 2,
    );
  return b;
}

const result = [];
for (const [i, line] of LINES.entries()) {
  const r = await kokoro.run({
    text: line.text,
    baseVoice: "am_liam",
    tensionVoice: "am_michael",
    voiceTension: line.tension,
    blendPower: 2,
    speed: line.speed,
  });
  const samples = Float32Array.from(r.samples);
  fs.writeFileSync(
    path.join(OUT, "voice", `l${i}.wav`),
    wav(samples, r.sampleRate),
  );
  const lp = await aligner.run({ samples, sampleRate: r.sampleRate });
  const words = splitWords(line.text);
  const V = vocab.blank + 1;
  const enc = encodeWords(vocab, words);
  const spans = ctcAlign(lp, lp.length / V, V, enc.ids, vocab.blank, 0.08);
  const timed = spans
    ? wordTimings(vocab, words, enc.word, enc.ids, spans).map((w) => ({
        ...w,
        start: Math.max(0, w.start - 0.025),
      }))
    : null;
  const dur = samples.length / r.sampleRate;
  result.push({ i, dur, words: timed });
  console.log(
    `l${i} ${dur.toFixed(2)}s ${(words.length / dur).toFixed(2)} wps aligned=${!!timed} words=${words.length}`,
  );
}
fs.writeFileSync(path.join(OUT, "voice.json"), JSON.stringify(result, null, 1));
const total = result.reduce((a, r) => a + r.dur, 0);
console.log("voice total", total.toFixed(1), "s");
await kokoro.destroy();
await aligner.destroy();
