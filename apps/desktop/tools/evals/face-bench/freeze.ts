/**
 * Turns your review into the frozen bench.
 *
 *   pnpm bench:freeze <path/to/face-bench-review.json>
 *
 * Writes tools/evals/face-bench/bench.json — committed, so every later encoder
 * is scored on exactly the same faces and labels. Skipped faces and faces left
 * unnamed are dropped: an unverified label is worse than no label.
 */
import fs from 'node:fs'
import path from 'node:path'
import { BENCH_FILE, OUT_DIR, splitter, type BenchFace, type BenchFile, type UniverseFace, type UniverseRef } from './common'

const reviewPath = process.argv[2]
if (!reviewPath) {
  console.error('usage: pnpm bench:freeze <face-bench-review.json>')
  process.exit(1)
}
const review = JSON.parse(fs.readFileSync(reviewPath, 'utf8')) as {
  decisions: Record<string, { label: string; hardAngle: boolean; occluded: boolean }>
}
const snap = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'candidates.json'), 'utf8')) as {
  faces: UniverseFace[]
  refs: UniverseRef[]
  members: Record<string, string[]>
}

const splitOf = splitter(snap.faces)
const bench: BenchFace[] = []
let dropped = 0
for (const [key, d] of Object.entries(review.decisions)) {
  if (!d.label || d.label === '__skip__') {
    dropped++
    continue
  }
  bench.push({ key, label: d.label, hardAngle: d.hardAngle, occluded: d.occluded, split: splitOf(key) })
}

const file: BenchFile = {
  version: 1,
  created: new Date().toISOString(),
  faces: snap.faces,
  refs: snap.refs,
  members: snap.members,
  bench,
}
fs.writeFileSync(BENCH_FILE, JSON.stringify(file))
const count = (fn: (b: BenchFace) => boolean) => bench.filter(fn).length
console.log(`[freeze] ${bench.length} verified faces (${dropped} skipped or left unnamed) -> ${BENCH_FILE}`)
console.log(
  `  dev ${count((b) => b.split === 'dev')} / test ${count((b) => b.split === 'test')} · ` +
    `unknown ${count((b) => b.label.startsWith('__'))} · hard angle ${count((b) => b.hardAngle)} · occluded ${count((b) => b.occluded)}`,
)

