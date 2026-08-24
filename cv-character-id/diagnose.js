// Is the embedding space actually bad, or was the *comparison* set up badly?
// Sweeps the two things that matter in a similarity search and reports rank-1
// + gap-to-runner-up rather than absolute cosine (which is meaningless here):
//
//   crop margin  — gallery refs are built at 0.12 (castRegistry FACE_MARGIN).
//                  Cropping queries at 0.28 compares different framings.
//   centering    — CLIP embeddings share a large common mean component, so raw
//                  cosine largely measures "is this a CLIP image vector".
//                  Subtracting the mean is the standard anisotropy fix.
//
//   node diagnose.js
//
// Caches detections to samples/detections.json so re-runs skip the slow YOLO pass.
const fs = require('fs')
const path = require('path')
const sharp = require('sharp')
const config = require('./config')
const { cropPanel } = require('./cropPanel')
const { detectFaces } = require('./faceDetector')
const { embedFace } = require('./embedder')
const { expandBbox, cosineSim } = require('./geometry')
const { pickPanels } = require('./sample')

// Deliberately NOT under samples/ — sample.js wipes that directory on every run,
// which silently deleted this cache and forced a needless 4-minute re-detect.
const DETECTIONS = path.join(__dirname, 'detections.cache.json')
const MARGINS = [0.12, 0.28]

/** Detect once, reuse forever — the YOLO pass is the only slow part. */
async function getDetections(panels) {
  if (fs.existsSync(DETECTIONS)) return JSON.parse(fs.readFileSync(DETECTIONS, 'utf8'))
  const out = []
  for (const panel of panels) {
    const panelBuf = await cropPanel(panel.rawImage, panel.bbox)
    if (!panelBuf) continue
    const faces = await detectFaces(panelBuf)
    const meta = await sharp(panelBuf).metadata()
    out.push({ panel, faces, width: meta.width, height: meta.height })
    process.stdout.write('.')
  }
  fs.writeFileSync(DETECTIONS, JSON.stringify(out))
  console.log()
  return out
}

function centre(vectors) {
  const mean = new Array(vectors[0].length).fill(0)
  for (const v of vectors) for (let i = 0; i < v.length; i++) mean[i] += v[i] / vectors.length
  return (v) => {
    const c = v.map((x, i) => x - mean[i])
    const n = Math.sqrt(c.reduce((s, x) => s + x * x, 0)) || 1
    return c.map((x) => x / n)
  }
}

/** Top-3 gallery names for one query vector, best first. */
function rank(query, gallery, transform) {
  const q = transform(query)
  return gallery
    .map((g) => ({ name: g.name, score: cosineSim(q, transform(g.embedding)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(config.manifestPath, 'utf8'))
  const panels = pickPanels(manifest.panels, 2)
  const detections = await getDetections(panels)

  for (const margin of MARGINS) {
    // Gallery refs are already cropped+resized on disk, so they are re-embedded
    // as-is; only the query margin varies.
    const gallery = []
    for (const entry of manifest.gallery) {
      gallery.push({ name: entry.name, embedding: await embedFace(fs.readFileSync(entry.refImage)) })
    }

    const queries = []
    for (const d of detections) {
      const panelBuf = await cropPanel(d.panel.rawImage, d.panel.bbox)
      for (const [i, face] of d.faces.entries()) {
        const [x1, y1, x2, y2] = expandBbox([face.x1, face.y1, face.x2, face.y2], margin, d.width, d.height).map(Math.round)
        if (x2 - x1 <= 0 || y2 - y1 <= 0) continue
        const buf = await sharp(panelBuf).extract({ left: x1, top: y1, width: x2 - x1, height: y2 - y1 }).png().toBuffer()
        queries.push({ id: `ch${d.panel.chapterNumber}_p${d.panel.panelIndex}_f${i}`, embedding: await embedFace(buf) })
      }
    }

    const centred = centre([...gallery.map((g) => g.embedding), ...queries.map((q) => q.embedding)])
    for (const [label, transform] of [['raw', (v) => v], ['centred', centred]]) {
      const gaps = []
      const winners = new Map()
      for (const q of queries) {
        const top = rank(q.embedding, gallery, transform)
        gaps.push(top[0].score - top[1].score)
        winners.set(top[0].name, (winners.get(top[0].name) ?? 0) + 1)
      }
      gaps.sort((a, b) => a - b)
      const spread = winners.size
      console.log(
        `margin ${margin.toFixed(2)} ${label.padEnd(8)}  ` +
        `median gap ${gaps[Math.floor(gaps.length / 2)].toFixed(4)}  ` +
        `max gap ${gaps[gaps.length - 1].toFixed(4)}  ` +
        `distinct winners ${spread}/${gallery.length}`,
      )
    }
  }

  // The decisive per-face view: if the top-3 for the same visible character keeps
  // reshuffling, no threshold or margin rule can rescue this encoder.
  const gallery = []
  for (const entry of manifest.gallery) {
    gallery.push({ name: entry.name, embedding: await embedFace(fs.readFileSync(entry.refImage)) })
  }
  console.log('\nTop-3 per face (margin 0.12, centred):')
  const all = []
  for (const d of detections) {
    const panelBuf = await cropPanel(d.panel.rawImage, d.panel.bbox)
    for (const [i, face] of d.faces.entries()) {
      const [x1, y1, x2, y2] = expandBbox([face.x1, face.y1, face.x2, face.y2], 0.12, d.width, d.height).map(Math.round)
      if (x2 - x1 <= 0 || y2 - y1 <= 0) continue
      const buf = await sharp(panelBuf).extract({ left: x1, top: y1, width: x2 - x1, height: y2 - y1 }).png().toBuffer()
      all.push({ id: `ch${String(d.panel.chapterNumber).padStart(2, '0')}_p${String(d.panel.panelIndex).padStart(3, '0')}_f${i}`, embedding: await embedFace(buf) })
    }
  }
  const t = centre([...gallery.map((g) => g.embedding), ...all.map((q) => q.embedding)])
  for (const q of all) {
    const top = rank(q.embedding, gallery, t)
    console.log(`${q.id}  ${top.map((x) => `${x.name} ${x.score.toFixed(3)}`).join('  |  ')}`)
  }
}

if (require.main === module) main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
