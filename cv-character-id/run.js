// Orchestrator: crop each manifest panel -> detect faces -> expand for hair ->
// embed -> match against the character gallery -> append one JSON line per
// face to results.jsonl. Requires manifest.json (run exportData.js first) and
// the two ONNX models in config.js (see README.md "Models").
//
//   node exportData.js && node run.js
const fs = require('fs')
const sharp = require('sharp')
const config = require('./config')
const { cropPanel } = require('./cropPanel')
const { detectFaces } = require('./faceDetector')
const { embedFace } = require('./embedder')
const { expandBbox, matchCharacter, meanVector, centreVector } = require('./geometry')

async function embedGallery(gallery) {
  const embedded = []
  for (const entry of gallery) {
    const buf = fs.readFileSync(entry.refImage)
    embedded.push({ name: entry.name, embedding: await embedFace(buf) })
  }
  return embedded
}

/** Detect + embed every face in one panel. Matching happens later, once the batch mean is known. */
async function processPanel(panel) {
  const panelBuf = await cropPanel(panel.rawImage, panel.bbox)
  if (!panelBuf) return []

  const faces = await detectFaces(panelBuf)
  if (faces.length === 0) return []

  const meta = await sharp(panelBuf).metadata()
  const results = []
  for (const face of faces) {
    const expanded = expandBbox([face.x1, face.y1, face.x2, face.y2], config.faceMargin, meta.width, meta.height)
    const [x1, y1, x2, y2] = expanded.map(Math.round)
    if (x2 - x1 <= 0 || y2 - y1 <= 0) continue

    const faceBuf = await sharp(panelBuf).extract({ left: x1, top: y1, width: x2 - x1, height: y2 - y1 }).png().toBuffer()
    results.push({
      panelId: panel.panelId,
      chapterNumber: panel.chapterNumber,
      panelIndex: panel.panelIndex,
      faceBox: [x1, y1, x2, y2],
      detectConf: face.conf,
      embedding: await embedFace(faceBuf),
    })
  }
  return results
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(config.manifestPath, 'utf8'))
  console.log(`Embedding ${manifest.gallery.length} gallery references...`)
  const gallery = await embedGallery(manifest.gallery)

  // Pass 1: detect + embed. Centring needs the mean over the whole batch, so no
  // face can be matched until every face is embedded. ~2KB per face, so holding
  // the batch in memory is cheaper than a second detection pass.
  const faces = []
  let processed = 0
  for (const panel of manifest.panels) {
    faces.push(...(await processPanel(panel)))
    processed++
    if (processed % 50 === 0) console.log(`${processed}/${manifest.panels.length} panels, ${faces.length} faces`)
  }

  // Pass 2: centre, then match on the gap to the runner-up.
  const mean = meanVector([...gallery.map((g) => g.embedding), ...faces.map((f) => f.embedding)])
  const centredGallery = gallery.map((g) => ({ name: g.name, embedding: centreVector(g.embedding, mean) }))

  const out = fs.createWriteStream(config.resultsPath, { flags: 'w' })
  let matched = 0
  for (const { embedding, ...face } of faces) {
    const m = matchCharacter(centreVector(embedding, mean), centredGallery, {
      threshold: config.matchThreshold,
      minGap: config.matchMinGap,
    })
    if (m.name) matched++
    out.write(JSON.stringify({ ...face, match: m.name, best: m.top3[0].name, runnerUp: m.runnerUp, score: m.score, gap: m.gap }) + '\n')
  }
  out.end()
  console.log(`Done. ${faces.length} faces, ${matched} matched, ${faces.length - matched} abstained -> ${config.resultsPath}`)
}

if (require.main === module) main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})

module.exports = { processPanel, embedGallery }
