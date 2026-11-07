import fs from "fs";
const SR = 11025;
const rd = (f) => {
  const b = fs.readFileSync(f);
  return new Float32Array(b.buffer, b.byteOffset, b.length / 4);
};
const full = rd("full.f32"),
  bass = rd("bass.f32");
const hop = Math.round(SR * 0.01); // 10ms frames
const rms = (x, i) => {
  let s = 0;
  for (let k = i; k < i + hop * 2 && k < x.length; k++) s += x[k] * x[k];
  return Math.sqrt(s / (hop * 2));
};
const N = Math.floor(full.length / hop);
const eF = new Float32Array(N),
  eB = new Float32Array(N);
for (let i = 0; i < N; i++) {
  eF[i] = rms(full, i * hop);
  eB[i] = rms(bass, i * hop);
}
const db = (v) => (20 * Math.log10(v + 1e-9)).toFixed(0).padStart(4);
// coarse map: 2s windows
let line = "";
for (let s = 0; s < N / 100; s += 2) {
  let f = 0,
    b = 0;
  for (let i = s * 100; i < (s + 2) * 100 && i < N; i++) {
    f += eF[i];
    b += eB[i];
  }
  line += `${String(s).padStart(4)}s F${db(f / 200)} B${db(b / 200)} |`;
  if ((s / 2) % 6 === 5) {
    console.log(line);
    line = "";
  }
}
console.log(line);
// onset envelope (bass) and tempo by autocorrelation
const on = new Float32Array(N);
for (let i = 1; i < N; i++) on[i] = Math.max(0, eB[i] - eB[i - 1]);
let best = 0,
  bestLag = 0;
for (let lag = 30; lag <= 100; lag++) {
  let s = 0;
  for (let i = 0; i + lag < N; i++) s += on[i] * on[i + lag];
  if (s > best) {
    best = s;
    bestLag = lag;
  }
}
console.log(
  "beat period",
  bestLag * 10,
  "ms =",
  (6000 / bestLag).toFixed(1),
  "BPM",
);
fs.writeFileSync(
  "env.json",
  JSON.stringify({
    eF: Array.from(eF),
    eB: Array.from(eB),
    on: Array.from(on),
    lag: bestLag,
  }),
);
