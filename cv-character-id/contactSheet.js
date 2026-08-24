// Verification kit. Reads index.tsv, so it re-renders in a second without
// re-running inference.
//
//   node contactSheet.js
//
// Writes three things:
//   samples/contact-sheet.png  numbered grid of every detected face + prediction
//   samples/gallery-sheet.png  the 10 enrolled reference faces being matched against
//   samples/verify.tsv         one row per face with a blank `truth` column to fill in
//
// The gallery sheet matters as much as the results: every prediction is a
// comparison against those 10 images, so a bad reference crop is an error
// source that no amount of threshold tuning can fix.
const fs = require('fs')
const path = require('path')
const sharp = require('sharp')
const config = require('./config')

const DIR = path.join(__dirname, 'samples')
const CELL = 190
const CAPTION = 34
const COLS = 7

function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Grid of `cells` ({ image, lines: [{text, colour}], bg }) -> one PNG. */
async function sheet(cells, outPath) {
  const cols = Math.min(COLS, cells.length)
  const composites = []
  for (const [i, c] of cells.entries()) {
    const left = (i % cols) * CELL
    const top = Math.floor(i / cols) * (CELL + CAPTION)
    composites.push({
      input: await sharp(c.image).resize(CELL - 8, CELL - 8, { fit: 'cover' }).png().toBuffer(),
      left: left + 4,
      top: top + 4,
    })
    const text = c.lines
      .map((l, n) => `<text x="${CELL / 2}" y="${13 + n * 14}" font-family="sans-serif" font-size="${n ? 10 : 11}" text-anchor="middle" fill="${l.colour}">${esc(l.text)}</text>`)
      .join('')
    composites.push({
      input: Buffer.from(`<svg width="${CELL}" height="${CAPTION}"><rect width="100%" height="100%" fill="${c.bg}"/>${text}</svg>`),
      left,
      top: top + CELL,
    })
    // Index badge, so a face can be referred to by number instead of by description.
    composites.push({
      input: Buffer.from(`<svg width="30" height="18"><rect width="100%" height="100%" fill="#24292f" opacity="0.85"/><text x="15" y="13" font-family="sans-serif" font-size="11" text-anchor="middle" fill="#ffffff">${i + 1}</text></svg>`),
      left: left + 4,
      top: top + 4,
    })
  }
  await sharp({
    create: { width: cols * CELL, height: Math.ceil(cells.length / cols) * (CELL + CAPTION), channels: 3, background: '#ffffff' },
  }).composite(composites).png().toFile(outPath)
}

async function main() {
  const rows = fs.readFileSync(path.join(DIR, 'index.tsv'), 'utf8').trim().split('\n').slice(1)
    .map((line) => {
      const [file, chapter, panel, match, best, runnerUp, score, gap] = line.split('\t')
      return { file, chapter, panel, match, best, runnerUp, score, gap }
    })

  // Caption: the name it settled on, plus the gap that decided it. Abstained
  // faces still show their best guess, greyed and parenthesised, so a
  // rejected-but-correct guess reads as "gap rule too strict" not as a blank.
  await sheet(rows.map((r) => {
    const accepted = r.match !== ''
    return {
      image: path.join(DIR, r.file),
      bg: accepted ? '#ffffff' : '#f0f0f0',
      lines: [
        { text: accepted ? r.match : `(${r.best})`, colour: accepted ? '#24292f' : '#57606a' },
        { text: `ch${r.chapter} p${r.panel} · gap ${r.gap}`, colour: accepted ? '#1a7f37' : '#8c959f' },
      ],
    }
  }), path.join(DIR, 'contact-sheet.png'))

  // The gallery being matched against — 10 images, one per enrolled character.
  const manifest = JSON.parse(fs.readFileSync(config.manifestPath, 'utf8'))
  await sheet(manifest.gallery.map((g) => ({
    image: g.refImage,
    bg: '#fff8e6',
    lines: [{ text: g.name, colour: '#24292f' }, { text: 'enrolled reference', colour: '#9a6700' }],
  })), path.join(DIR, 'gallery-sheet.png'))

  // Worksheet: same order and numbering as the contact sheet, `truth` left blank.
  fs.writeFileSync(
    path.join(DIR, 'verify.tsv'),
    ['#\tchapter\tpanel\tpredicted\tgap\taccepted\trunnerUp\ttruth',
      ...rows.map((r, i) => [i + 1, r.chapter, r.panel, r.match || r.best, r.gap,
        r.match ? 'yes' : 'no', r.runnerUp, ''].join('\t')),
    ].join('\n') + '\n',
  )

  console.log(`${rows.length} faces -> contact-sheet.png, ${manifest.gallery.length} refs -> gallery-sheet.png, verify.tsv`)
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
