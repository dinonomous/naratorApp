/** Offline adapter: read a COPY of app.db without opening Electron or changing source assets. */
import path from 'node:path'
import os from 'node:os'
import type Database from 'better-sqlite3'
import { openLegacySource, openStripSource, type ChapterImageSource } from '../../main/shared/media/chapterImage'

export const defaultStorageRoot = path.join(os.homedir(), '.config', 'my-nextron-app (development)', 'storage')

export async function openStoredChapter(
  db: Database.Database,
  chapterId: number,
  storageRoot = defaultStorageRoot,
): Promise<ChapterImageSource> {
  const row = db.prepare('SELECT * FROM chapters WHERE id = ?').get(chapterId) as
    { raw_image_asset_id: string | null; raw_image_width?: number; raw_image_height?: number; raw_image_revision?: string } | undefined
  if (!row) throw new Error(`Chapter ${chapterId} does not exist`)
  if (row.raw_image_revision) {
    const strips = db
      .prepare(
        'SELECT s.strip_index,s.width,s.height,s.offset_y,a.rel_path FROM chapter_image_strips s ' +
          'LEFT JOIN assets a ON a.id=s.asset_id WHERE s.chapter_id=? ORDER BY s.strip_index',
      )
      .all(chapterId) as Array<{ strip_index: number; width: number; height: number; offset_y: number; rel_path: string | null }>
    return openStripSource({
      width: row.raw_image_width ?? 0,
      height: row.raw_image_height ?? 0,
      revision: row.raw_image_revision,
      strips: strips.map((s, index) => {
        if (s.strip_index !== index || !s.rel_path) throw new Error(`Chapter ${chapterId} has missing image strips`)
        return { path: path.join(storageRoot, s.rel_path), width: s.width, height: s.height, offsetY: s.offset_y }
      }),
    })
  }
  const asset = db.prepare('SELECT rel_path FROM assets WHERE id=?').get(row.raw_image_asset_id) as { rel_path: string } | undefined
  if (!asset) throw new Error(`Chapter ${chapterId} has no raw image`)
  return openLegacySource(
    path.join(storageRoot, asset.rel_path),
    `legacy:${row.raw_image_asset_id}`,
    path.join(storageRoot, 'cache', 'chapter-bands'),
  )
}
