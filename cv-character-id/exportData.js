// Read-only export from the app's SQLite DB into manifest.json: the character
// gallery (name + reference face path) and the panel test set (bbox + raw
// image path), for the series in config.seriesSlug.
//
// Never writes to app.db (opened readonly). Run once per series before run.js:
//   node exportData.js
const fs = require('fs')
const path = require('path')
const Database = require('better-sqlite3')
const config = require('./config')

function assetPath(db, assetId) {
  const row = db.prepare('select rel_path from assets where id = ?').get(assetId)
  return row ? path.join(config.storageRoot, row.rel_path) : null
}

function exportGallery(db) {
  const chars = db
    .prepare('select id, name, description from characters where series_slug = ?')
    .all(config.seriesSlug)

  const gallery = []
  for (const char of chars) {
    // Mirrors getPrimaryReference in the app: most recent reference row wins.
    const ref = db
      .prepare('select asset_id from character_references where character_id = ? order by id desc limit 1')
      .get(char.id)
    if (!ref) continue
    const refImage = assetPath(db, ref.asset_id)
    if (!refImage) continue
    gallery.push({ characterId: char.id, name: char.name, description: char.description, refImage })
  }
  return gallery
}

function exportPanels(db) {
  const rows = db
    .prepare(
      `select p.id as panel_id, p.chapter_id, c.chapter_number, p.panel_index,
              p.bbox_x1, p.bbox_y1, p.bbox_x2, p.bbox_y2, c.raw_image_asset_id
       from panels p
       join chapters c on c.id = p.chapter_id
       where c.series_slug = ?
       order by c.chapter_number, p.panel_index`,
    )
    .all(config.seriesSlug)

  const panels = []
  for (const r of rows) {
    if ([r.bbox_x1, r.bbox_y1, r.bbox_x2, r.bbox_y2, r.raw_image_asset_id].some((v) => v === null)) continue
    const rawImage = assetPath(db, r.raw_image_asset_id)
    if (!rawImage) continue
    panels.push({
      panelId: r.panel_id,
      chapterId: r.chapter_id,
      chapterNumber: r.chapter_number,
      panelIndex: r.panel_index,
      bbox: [r.bbox_x1, r.bbox_y1, r.bbox_x2, r.bbox_y2],
      rawImage,
    })
  }
  return panels
}

function main() {
  const db = new Database(config.dbPath, { readonly: true })
  const manifest = {
    seriesSlug: config.seriesSlug,
    gallery: exportGallery(db),
    panels: exportPanels(db),
  }
  db.close()

  fs.writeFileSync(config.manifestPath, JSON.stringify(manifest, null, 2))
  console.log(
    `Wrote ${manifest.gallery.length} gallery entries, ${manifest.panels.length} panels -> ${config.manifestPath}`,
  )
}

if (require.main === module) main()

module.exports = { exportGallery, exportPanels }
