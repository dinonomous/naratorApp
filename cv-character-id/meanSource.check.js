// Why is the app less accurate than this prototype measured?
//
//   node meanSource.check.js
//
// Prime suspect: the centring mean. Every number measured here came from a mean
// over gallery + the query faces being scored. The app's refreshSeriesEmbeddings
// computes it from the ~10 gallery REFERENCES alone, because it runs at
// enrolment time when no query faces exist. Same code path otherwise, different
// centre — and centring is the step that made matching work at all.
//
// Scored against the 15 hand-verified faces in samples/verify.tsv.
const fs = require('fs')
const path = require('path')
const config = require('./config')
const { embedFace } = require('./embedder')
const { cosineSim, meanVector, centreVector } = require('./geometry')

const DIR = path.join(__dirname, 'samples')

// Same ground truth as phase0.check.js — rows the user confirmed CORRECT.
const TRUTH = {
  1: 'mikey', 2: 'mikey', 9: 'mikey', 20: 'mikey', 23: 'mikey', 30: 'mikey',
  6: 'davina', 8: 'davina', 10: 'davina', 17: 'davina',
  5: 'mr. angelini', 7: 'mr. angelini', 13: 'mr. angelini',
  3: 'Niccolo (Nico)',
  4: 'Valentine (Val)',
}

function score(query, gallery, mean, minGap) {
  const q = centreVector(query, mean)
  const ranked = gallery
    .map((g) => ({ name: g.name, score: cosineSim(q, centreVector(g.embedding, mean)) }))
    .sort((a, b) => b.score - a.score)
  const gap = ranked[0].score - ranked[1].score
  return { best: ranked[0].name, gap, accepted: gap >= minGap }
}

function evaluate(label, gallery, mean, labelled, minGap) {
  let rank1 = 0
  let named = 0
  let namedCorrect = 0
  const gaps = []
  for (const f of labelled) {
    const r = score(f.embedding, gallery, mean, minGap)
    if (r.best === f.truth) rank1++
    if (r.accepted) {
      named++
      if (r.best === f.truth) namedCorrect++
    }
    gaps.push(r.gap)
  }
  gaps.sort((a, b) => a - b)
  console.log(
    `${label.padEnd(34)} rank-1 ${rank1}/${labelled.length}  ` +
      `named ${named}/${labelled.length} (${namedCorrect} right)  ` +
      `median gap ${gaps[Math.floor(gaps.length / 2)].toFixed(4)}`,
  )
  return { rank1, named, namedCorrect }
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(config.manifestPath, 'utf8'))
  const files = fs.readFileSync(path.join(DIR, 'index.tsv'), 'utf8').trim().split('\n').slice(1)
    .map((l) => l.split('\t')[0])

  const gallery = []
  for (const g of manifest.gallery) {
    gallery.push({ name: g.name, embedding: await embedFace(fs.readFileSync(g.refImage)) })
  }

  const labelled = []
  for (const [row, truth] of Object.entries(TRUTH)) {
    const file = files[Number(row) - 1]
    labelled.push({ row: Number(row), truth, embedding: await embedFace(fs.readFileSync(path.join(DIR, file))) })
  }

  // Every detected face in the sample, not just the labelled ones — this is what
  // a real chapter's batch looks like when the app scores it.
  const allFaces = []
  for (const file of files) allFaces.push(await embedFace(fs.readFileSync(path.join(DIR, file))))

  const galleryOnly = meanVector(gallery.map((g) => g.embedding))
  const withQueries = meanVector([...gallery.map((g) => g.embedding), ...allFaces])

  console.log(`gallery ${gallery.length} refs, ${labelled.length} verified faces, ${allFaces.length} total faces`)
  console.log(`minGap ${config.matchMinGap}\n`)

  const a = evaluate('mean = gallery only (THE APP)', gallery, galleryOnly, labelled, config.matchMinGap)
  const b = evaluate('mean = gallery + panel faces', gallery, withQueries, labelled, config.matchMinGap)

  console.log(`\ndelta: rank-1 ${b.rank1 - a.rank1}, accepted ${b.named - a.named}, correct-when-named ${b.namedCorrect - a.namedCorrect}`)
  console.log(
    '\nHow far apart are the two centres? cosine ' +
      cosineSim(galleryOnly, withQueries).toFixed(4) +
      ' — 1.0 would mean the app is fine as-is.',
  )
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
