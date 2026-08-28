// Contact sheet of what the castId stage actually decided for one chapter,
// straight from the app DB — the only way to check accuracy is to look.
//
//   node chapterSheet.js 19 [--named-only]
//
// Unlike sample.js this re-runs no inference: it re-cuts each stored face box
// from the raw image, so it reflects exactly what the app wrote.
const fs = require('fs')
const path = require('path')
const sharp = require('sharp')
const Database = require('better-sqlite3')
const config = require('./config')

const CELL = 190
const CAPTION = 34
const COLS = 8

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

async function main() {
  const chapterNumber = Number(process.argv[2] || 19)
  const namedOnly = process.argv.includes('--named-only')
  const db = new Database(config.dbPath, { readonly: true })

  const rows = db
    .prepare(
      `SELECT f.*, p.panel_index, p.bbox_x1, p.bbox_y1, p.bbox_x2, p.bbox_y2, a.rel_path
       FROM panel_faces f
       JOIN panels p ON p.id = f.panel_id
       JOIN chapters c ON c.id = p.chapter_id
       JOIN assets a ON a.id = c.raw_image_asset_id
       WHERE c.series_slug = ? AND c.chapter_number = ?
       ORDER BY f.gap DESC`,
    )
    .all(config.seriesSlug, chapterNumber)
    .filter((r) => (namedOnly ? r.name : true))

  if (rows.length === 0) throw new Error(`no panel_faces for chapter ${chapterNumber}`)

  const outDir = path.join(__dirname, 'samples', `ch${chapterNumber}`)
  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })

  const composites = []
  const tsv = ['#\tpanel\tpredicted\taccepted\tgap\tdetectConf\ttruth']

  for (const [i, r] of rows.entries()) {
    const raw = path.join(config.storageRoot, r.rel_path)
    // Face boxes are panel-relative; shift them back into raw-image space.
    const left = Math.max(0, r.bbox_x1 + r.x1)
    const top = Math.max(0, r.bbox_y1 + r.y1)
    const width = Math.max(1, r.x2 - r.x1)
    const height = Math.max(1, r.y2 - r.y1)

    let face
    try {
      face = await sharp(raw).extract({ left, top, width, height }).png().toBuffer()
    } catch {
      continue
    }

    const col = i % COLS
    const row = Math.floor(i / COLS)
    composites.push({
      input: await sharp(face).resize(CELL - 8, CELL - 8, { fit: 'cover' }).png().toBuffer(),
      left: col * CELL + 4,
      top: row * (CELL + CAPTION) + 4,
    })

    const named = !!r.name
    const label = named ? r.name : `(${r.best})`
    composites.push({
      input: Buffer.from(
        `<svg width="${CELL}" height="${CAPTION}"><rect width="100%" height="100%" fill="${named ? '#ffffff' : '#f0f0f0'}"/>` +
          `<text x="${CELL / 2}" y="13" font-family="sans-serif" font-size="11" text-anchor="middle" fill="${named ? '#24292f' : '#57606a'}">${esc(label)}</text>` +
          `<text x="${CELL / 2}" y="27" font-family="sans-serif" font-size="10" text-anchor="middle" fill="${named ? '#1a7f37' : '#8c959f'}">p${r.panel_index} · gap ${r.gap.toFixed(3)}</text></svg>`,
      ),
      left: col * CELL,
      top: row * (CELL + CAPTION) + CELL,
    })
    composites.push({
      input: Buffer.from(
        `<svg width="30" height="18"><rect width="100%" height="100%" fill="#24292f" opacity="0.85"/>` +
          `<text x="15" y="13" font-family="sans-serif" font-size="11" text-anchor="middle" fill="#ffffff">${i + 1}</text></svg>`,
      ),
      left: col * CELL + 4,
      top: row * (CELL + CAPTION) + 4,
    })

    tsv.push(`${i + 1}\t${r.panel_index}\t${label}\t${named ? 'yes' : 'no'}\t${r.gap.toFixed(4)}\t${r.detect_conf.toFixed(3)}\t`)
  }

  const sheet = path.join(outDir, 'sheet.png')
  await sharp({
    create: {
      width: Math.min(COLS, rows.length) * CELL,
      height: Math.ceil(rows.length / COLS) * (CELL + CAPTION),
      channels: 3,
      background: '#ffffff',
    },
  })
    .composite(composites)
    .png()
    .toFile(sheet)

  fs.writeFileSync(path.join(outDir, 'verify.tsv'), tsv.join('\n') + '\n')
  console.log(`ch${chapterNumber}: ${rows.length} faces (${rows.filter((r) => r.name).length} named) -> ${sheet}`)
  db.close()
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
