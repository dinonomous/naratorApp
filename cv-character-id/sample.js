// Manual-verification sampler: runs the full pipeline over a handful of panels
// spread across every chapter and writes each detected face out as a PNG whose
// *filename carries the verdict*. Open the folder, look at the faces, read the
// names — that's the whole review loop. results.jsonl can't be checked by eye.
//
//   node sample.js          # 2 panels per chapter
//   node sample.js 5        # 5 panels per chapter
//
// Output: samples/ch03_p017_face0_MATCH-davina_0.912.png
//         samples/ch03_p017_face1_unmatched_0.734.png
// plus samples/index.tsv, one row per face, sorted by score.
const fs = require('fs')
const path = require('path')
const sharp = require('sharp')
const config = require('./config')
const { cropPanel } = require('./cropPanel')
const { detectFaces } = require('./faceDetector')
const { embedFace } = require('./embedder')
const { expandBbox, matchCharacter, meanVector, centreVector } = require('./geometry')

const OUT_DIR = path.join(__dirname, 'samples')
const PER_CHAPTER = Number(process.argv[2]) || 2

/** Evenly spaced panels from each chapter — not the first N, which are all title/establishing shots. */
function pickPanels(panels, perChapter) {
  const byChapter = new Map()
  for (const p of panels) {
    if (!byChapter.has(p.chapterNumber)) byChapter.set(p.chapterNumber, [])
    byChapter.get(p.chapterNumber).push(p)
  }
  const picked = []
  for (const [, list] of [...byChapter].sort((a, b) => a[0] - b[0])) {
    const step = Math.max(1, Math.floor(list.length / (perChapter + 1)))
    for (let i = 1; i <= perChapter && i * step < list.length; i++) picked.push(list[i * step])
  }
  return picked
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(config.manifestPath, 'utf8'))
  const panels = pickPanels(manifest.panels, PER_CHAPTER)

  console.log(`Embedding ${manifest.gallery.length} gallery references...`)
  const gallery = []
  for (const entry of manifest.gallery) {
    gallery.push({ name: entry.name, embedding: await embedFace(fs.readFileSync(entry.refImage)) })
  }

  fs.rmSync(OUT_DIR, { recursive: true, force: true })
  fs.mkdirSync(OUT_DIR, { recursive: true })

  // Two passes: centring needs the mean over the whole batch, so every face has
  // to be embedded before any of them can be matched. Cheap — the slow part is
  // detection, which still happens once.
  const faces = []
  for (const panel of panels) {
    const panelBuf = await cropPanel(panel.rawImage, panel.bbox)
    if (!panelBuf) continue
    const detected = await detectFaces(panelBuf)
    const meta = await sharp(panelBuf).metadata()

    for (const [i, face] of detected.entries()) {
      const [x1, y1, x2, y2] = expandBbox(
        [face.x1, face.y1, face.x2, face.y2], config.faceMargin, meta.width, meta.height,
      ).map(Math.round)
      if (x2 - x1 <= 0 || y2 - y1 <= 0) continue

      const faceBuf = await sharp(panelBuf)
        .extract({ left: x1, top: y1, width: x2 - x1, height: y2 - y1 }).png().toBuffer()
      faces.push({ panel, index: i, buf: faceBuf, embedding: await embedFace(faceBuf), detectConf: face.conf })
    }
    process.stdout.write('.')
  }

  const mean = meanVector([...gallery.map((g) => g.embedding), ...faces.map((f) => f.embedding)])
  const centredGallery = gallery.map((g) => ({ name: g.name, embedding: centreVector(g.embedding, mean) }))

  const rows = []
  for (const f of faces) {
    const match = matchCharacter(centreVector(f.embedding, mean), centredGallery, {
      threshold: config.matchThreshold,
      minGap: config.matchMinGap,
    })

    const ch = String(f.panel.chapterNumber).padStart(2, '0')
    const px = String(f.panel.panelIndex).padStart(3, '0')
    // Unmatched faces still name their best guess, so a rejected-but-correct
    // guess is visible as "the gap rule is too strict" rather than as a blank.
    const verdict = match.name ? `MATCH-${match.name}` : `no-${match.top3[0].name}`
    fs.writeFileSync(
      path.join(OUT_DIR, `ch${ch}_p${px}_face${f.index}_${verdict}_gap${match.gap.toFixed(3)}.png`),
      f.buf,
    )

    rows.push({
      file: `ch${ch}_p${px}_face${f.index}_${verdict}_gap${match.gap.toFixed(3)}.png`,
      chapter: f.panel.chapterNumber, panelIndex: f.panel.panelIndex, panelId: f.panel.panelId,
      match: match.name ?? '', best: match.top3[0].name, runnerUp: match.runnerUp,
      score: match.score, gap: match.gap, detectConf: f.detectConf,
    })
  }

  rows.sort((a, b) => b.gap - a.gap)
  fs.writeFileSync(
    path.join(OUT_DIR, 'index.tsv'),
    ['file\tchapter\tpanel\tmatch\tbest\trunnerUp\tscore\tgap\tdetectConf',
      ...rows.map((r) => [r.file, r.chapter, r.panelIndex, r.match, r.best, r.runnerUp,
        r.score.toFixed(4), r.gap.toFixed(4), r.detectConf.toFixed(3)].join('\t')),
    ].join('\n') + '\n',
  )

  const matched = rows.filter((r) => r.match).length
  console.log(`\n${panels.length} panels -> ${rows.length} faces, ${matched} matched, ${rows.length - matched} abstained. -> ${OUT_DIR}`)
}

module.exports = { pickPanels }

if (require.main === module) main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
