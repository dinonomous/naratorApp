// Phase 0: does giving a character MORE reference images actually help?
//
//   node phase0.check.js
//
// The claim under test is that one frontal reference per character is what
// breaks profile/angle queries, and that max-cosine over several references
// fixes it. That is a hypothesis, not a measurement — if CLIP encodes a profile
// as a different *concept* rather than the same identity at another angle, extra
// references buy nothing and the real answer is a different encoder. Deciding
// this costs an afternoon here and saves a pointless schema migration.
//
// Method: leave-one-out over the faces the user hand-verified (samples/verify.tsv).
// For each labelled face, score it against
//   baseline — the 10 enrolled gallery refs, one image each (today's behaviour)
//   multi    — the same 10, plus every OTHER verified face as an extra reference
//              for its own character; a character scores max-cosine over its refs
// The query face is always excluded from its own gallery, so nothing is ever
// matched against itself.
const fs = require('fs')
const path = require('path')
const config = require('./config')
const { embedFace } = require('./embedder')
const { cosineSim, meanVector, centreVector } = require('./geometry')

const DIR = path.join(__dirname, 'samples')

// Ground truth from the user's manual pass (samples/verify.tsv), keyed by the
// row number in that file. Only rows confirmed CORRECT are listed — row 11 was
// confirmed wrong but its true identity was never established, and row 41 is
// known to be "not Wiz" without a confirmed name, so both are unusable as labels.
const TRUTH = {
  1: 'mikey', 2: 'mikey', 9: 'mikey', 20: 'mikey', 23: 'mikey', 30: 'mikey',
  6: 'davina', 8: 'davina', 10: 'davina', 17: 'davina',
  5: 'mr. angelini', 7: 'mr. angelini', 13: 'mr. angelini',
  3: 'Niccolo (Nico)',
  4: 'Valentine (Val)',
}

/**
 * Character score from its reference images.
 *
 * `max` is the obvious choice and the wrong one: the maximum of N samples grows
 * with N, so a character with 5 references outbids one with 1 on chance alone.
 * `mean` and `centroid` are count-neutral. Which of the three wins is exactly
 * what Phase 0 has to settle before any of this reaches the schema.
 */
function scoreGallery(query, refsByName, transform, mode = 'max') {
  const q = transform(query)
  return Object.entries(refsByName)
    .map(([name, vectors]) => {
      const sims = vectors.map((v) => cosineSim(q, transform(v)))
      if (mode === 'max') return { name, score: Math.max(...sims) }
      if (mode === 'mean') return { name, score: sims.reduce((a, b) => a + b, 0) / sims.length }
      // centroid: average the reference vectors first, then compare once.
      const c = vectors[0].map((_, i) => vectors.reduce((s, v) => s + transform(v)[i], 0) / vectors.length)
      const n = Math.sqrt(c.reduce((s, x) => s + x * x, 0)) || 1
      return { name, score: cosineSim(q, c.map((x) => x / n)) }
    })
    .sort((a, b) => b.score - a.score)
}

function evaluate(labelled, refsByName, transform, { leaveOneOut }) {
  let correct = 0
  const gaps = []
  const wrong = []
  for (const f of labelled) {
    const refs = leaveOneOut
      ? Object.fromEntries(Object.entries(refsByName).map(([n, vs]) => [n, vs.filter((v) => v !== f.embedding)]))
      : refsByName
    // A character whose only reference was held out can't be scored at all.
    const usable = Object.fromEntries(Object.entries(refs).filter(([, vs]) => vs.length > 0))
    const ranked = scoreGallery(f.embedding, usable, transform)
    if (ranked[0].name === f.truth) correct++
    else wrong.push(`row${f.row} ${f.truth} -> ${ranked[0].name}`)
    gaps.push(ranked[0].score - ranked[1].score)
  }
  gaps.sort((a, b) => a - b)
  return { correct, total: labelled.length, medianGap: gaps[Math.floor(gaps.length / 2)], wrong }
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(config.manifestPath, 'utf8'))
  const files = fs.readFileSync(path.join(DIR, 'index.tsv'), 'utf8').trim().split('\n').slice(1)
    .map((l) => l.split('\t')[0])

  // Enrolled references — one per character, exactly what the app stores today.
  const enrolled = {}
  for (const g of manifest.gallery) enrolled[g.name] = [await embedFace(fs.readFileSync(g.refImage))]

  // The hand-verified panel faces, which double as both queries and extra refs.
  const labelled = []
  for (const [row, truth] of Object.entries(TRUTH)) {
    const file = files[Number(row) - 1]
    labelled.push({ row: Number(row), truth, file, embedding: await embedFace(fs.readFileSync(path.join(DIR, file))) })
  }

  const counts = {}
  for (const f of labelled) counts[f.truth] = (counts[f.truth] ?? 0) + 1
  console.log(`${labelled.length} verified faces across ${Object.keys(counts).length} characters:`,
    Object.entries(counts).map(([n, c]) => `${n} ${c}`).join(', '))
  console.log(`gallery: ${manifest.gallery.length} characters, 1 enrolled ref each\n`)

  const withExtras = Object.fromEntries(Object.entries(enrolled).map(([n, vs]) => [n, [...vs]]))
  for (const f of labelled) withExtras[f.truth]?.push(f.embedding)

  const mean = meanVector([
    ...Object.values(enrolled).flat(),
    ...labelled.map((f) => f.embedding),
  ])
  const centred = (v) => centreVector(v, mean)

  for (const [label, transform] of [['raw    ', (v) => v], ['centred', centred]]) {
    const base = evaluate(labelled, enrolled, transform, { leaveOneOut: false })
    const multi = evaluate(labelled, withExtras, transform, { leaveOneOut: true })
    console.log(`${label} baseline (1 ref)   rank-1 ${base.correct}/${base.total}  median gap ${base.medianGap.toFixed(4)}`)
    console.log(`${label} multi-ref (LOO)    rank-1 ${multi.correct}/${multi.total}  median gap ${multi.medianGap.toFixed(4)}`)
    if (base.wrong.length) console.log(`${label}   baseline misses: ${base.wrong.join(', ')}`)
    if (multi.wrong.length) console.log(`${label}   multi-ref misses: ${multi.wrong.join(', ')}`)
    console.log()
  }

  // The number that actually decides anything: rank-1 is selection-biased (every
  // label came from a row the user confirmed CORRECT), but recall is not. These
  // faces were all right and some were abstained anyway for want of margin, so
  // "how many now clear config.matchMinGap" is the real payoff of extra refs.
  console.log(`Per-face gap, centred (bar = matchMinGap ${config.matchMinGap}):`)
  const looFor = (f) => Object.fromEntries(
    Object.entries(withExtras).map(([n, vs]) => [n, vs.filter((v) => v !== f.embedding)]).filter(([, vs]) => vs.length > 0),
  )
  const clears = { '1ref': 0, max: 0, mean: 0, centroid: 0 }
  const gapOf = (ranked) => ranked[0].score - ranked[1].score

  console.log('  row  character         1ref     max     mean  centroid')
  for (const f of labelled) {
    const loo = looFor(f)
    const g = {
      '1ref': gapOf(scoreGallery(f.embedding, enrolled, centred)),
      max: gapOf(scoreGallery(f.embedding, loo, centred, 'max')),
      mean: gapOf(scoreGallery(f.embedding, loo, centred, 'mean')),
      centroid: gapOf(scoreGallery(f.embedding, loo, centred, 'centroid')),
    }
    for (const k of Object.keys(clears)) if (g[k] >= config.matchMinGap) clears[k]++
    console.log(`  ${String(f.row).padStart(3)}  ${f.truth.padEnd(15)} ` +
      Object.keys(clears).map((k) => g[k].toFixed(4).padStart(7)).join(' '))
  }

  console.log(`\nrank-1 (LOO): ` + ['max', 'mean', 'centroid']
    .map((m) => `${m} ${labelled.filter((f) => scoreGallery(f.embedding, looFor(f), centred, m)[0].name === f.truth).length}/${labelled.length}`)
    .join('  '))
  console.log(`clears the ${config.matchMinGap} bar: ` +
    Object.entries(clears).map(([k, v]) => `${k} ${v}/${labelled.length}`).join('  '))
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
