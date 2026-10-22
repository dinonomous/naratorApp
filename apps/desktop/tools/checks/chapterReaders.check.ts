// Offline tools must not silently omit segmented chapters through a legacy-asset SQL join.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { openMemoryDb } from './memoryDb'
import { openStoredChapter } from '../evals/chapterSources'

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chapter-readers-'))
  const { sqlite } = openMemoryDb()
  try {
    const pixels = Buffer.from(Array.from({ length: 8 * 9 * 3 }, (_, i) => i % 251))
    await sharp(pixels, { raw: { width: 8, height: 9, channels: 3 } })
      .png()
      .toFile(path.join(root, 'legacy.png'))
    for (const [i, top, height] of [
      [0, 0, 4],
      [1, 4, 5],
    ]) {
      await sharp(pixels.subarray(top * 8 * 3, (top + height) * 8 * 3), { raw: { width: 8, height, channels: 3 } })
        .png()
        .toFile(path.join(root, `part${i}.png`))
    }
    sqlite.exec("INSERT INTO series(slug,title) VALUES('s','S')")
    const asset = sqlite.prepare("INSERT INTO assets(id,kind,mime,rel_path,size,origin) VALUES(?,'image','image/png',?,1,'generated')")
    asset.run('old', 'legacy.png')
    asset.run('a', 'part0.png')
    asset.run('b', 'part1.png')
    sqlite.exec("INSERT INTO chapters(id,series_slug,chapter_number,raw_image_asset_id) VALUES(1,'s',1,'old')")
    sqlite.exec(
      "INSERT INTO chapters(id,series_slug,chapter_number,raw_image_width,raw_image_height,raw_image_revision) VALUES(2,'s',2,8,9,'r')",
    )
    sqlite.exec(
      "INSERT INTO chapter_image_strips(chapter_id,strip_index,asset_id,width,height,offset_y) VALUES(2,0,'a',8,4,0),(2,1,'b',8,5,4)",
    )
    const legacy = await openStoredChapter(sqlite, 1, root)
    const segmented = await openStoredChapter(sqlite, 2, root)
    const box = { left: 2, top: 3, width: 4, height: 4 }
    assert.deepEqual(await segmented.readRegion(box), await legacy.readRegion(box))
    legacy.close()
    segmented.close()
    sqlite.exec('UPDATE chapter_image_strips SET strip_index=3 WHERE chapter_id=2 AND strip_index=1')
    await assert.rejects(openStoredChapter(sqlite, 2, root), /missing image strips/)
    console.log('chapterReaders.check.ts: all assertions passed')
  } finally {
    sqlite.close()
    await fsp.rm(root, { recursive: true, force: true })
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
