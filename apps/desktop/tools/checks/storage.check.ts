// D-4: what decides which files get DELETED. The orphan sweep runs on every startup and `deleteAsset` is behind the
// Assets page, so a wrong reference list loses a user's files and a missed one leaks disk. Real SQL, real files in
// a temp root, the real migrations; no electron (the root is injected, see shared/storage/paths.ts).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openMemoryDb } from './memoryDb'
import { configureStorageRoot, ensureDirs } from '../../main/shared/storage/paths'
import { deleteAsset, getAsset, importFile, resolvePath } from '../../main/shared/storage/index'
import { detachAsset, replaceAsset, sweepOrphanedAssets } from '../../main/shared/storage/lifecycle'
import * as musicAnalysisRepo from '../../main/shared/db/repository/musicAnalysis'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'narator-storage-check-'))
configureStorageRoot(() => root)
ensureDirs()
const { sqlite } = openMemoryDb()

let n = 0
async function asset(origin: 'generated' | 'import', ext = '.png') {
  const src = path.join(root, `src-${++n}${ext}`)
  fs.writeFileSync(src, `bytes ${n}`)
  const a = await importFile(src, origin)
  assert.ok(fs.existsSync(resolvePath(a.id)!), 'import wrote the bytes')
  return a.id
}
const onDisk = (id: string) => {
  const rel = sqlite.prepare('SELECT rel_path FROM assets WHERE id = ?').get(id) as { rel_path: string } | undefined
  return rel ? fs.existsSync(path.join(root, rel.rel_path)) : false
}

async function main() {
  // Every place a file can be referenced from. Each one must protect its asset from the sweep.
  const held = {
    thumb: await asset('generated'),
    outro: await asset('import', '.mp4'),
    raw: await asset('generated'),
    vid: await asset('generated', '.mp4'),
    face: await asset('generated'),
    layer: await asset('import', '.wav'),
    track: await asset('import', '.mp3'),
    recap: await asset('generated', '.mp4'),
    rangeVid: await asset('generated', '.mp4'),
    rangeThumb: await asset('generated'),
    shortVid: await asset('generated', '.mp4'),
    shortVoice: await asset('generated', '.wav'),
    shortMusic: await asset('import', '.mp3'),
  }
  const orphanGenerated = await asset('generated')
  const orphanImported = await asset('import', '.wav')

  sqlite.exec(`
    INSERT INTO series (slug,title,thumbnail_asset_id,end_credits_asset_id) VALUES ('s','S','${held.thumb}','${held.outro}');
    INSERT INTO chapters (id,series_slug,chapter_number,raw_image_asset_id,video_asset_id) VALUES (1,'s',1,'${held.raw}','${held.vid}');
    INSERT INTO cast_members (id,series_slug,name) VALUES (1,'s','Rin');
    INSERT INTO cast_member_refs (id,cast_member_id,asset_id,label,chapter_number) VALUES (1,1,'${held.face}','face',1);
    INSERT INTO audio_layers (id,chapter_id,asset_id,start_seconds,gain,track) VALUES (1,1,'${held.layer}',0,1,0);
    INSERT INTO music_tracks (asset_id,emotion) VALUES ('${held.track}','tension');
    UPDATE series SET full_recap_asset_id = '${held.recap}' WHERE slug = 's';
  `)
  const rangeCols = sqlite.prepare("PRAGMA table_info('chapter_ranges')").all() as { name: string; notnull: number }[]
  assert.ok(rangeCols.some((c) => c.name === 'video_asset_id') && rangeCols.some((c) => c.name === 'thumbnail_asset_id'))
  sqlite.exec(
    `INSERT INTO chapter_ranges (series_slug,chapter_ids_json,video_asset_id,thumbnail_asset_id) VALUES ('s','[1]','${held.rangeVid}','${held.rangeThumb}')`,
  )

  sqlite.exec(
    `INSERT INTO shorts (series_slug,video_asset_id,voice_only_asset_id,music_asset_id) VALUES ('s','${held.shortVid}','${held.shortVoice}','${held.shortMusic}')`,
  )

  const result = await sweepOrphanedAssets()
  assert.deepEqual(result.ids, [orphanGenerated], 'only the unreferenced PIPELINE output is reclaimed')
  assert.equal(result.deleted, 1)
  assert.equal(result.keptImports, 1, 'an unreferenced user import is library material, not garbage')
  assert.equal(onDisk(orphanGenerated), false, "the orphan's bytes are gone from disk")
  assert.equal(getAsset(orphanGenerated), undefined)
  assert.ok(onDisk(orphanImported) && getAsset(orphanImported))
  for (const [name, id] of Object.entries(held)) assert.ok(onDisk(id) && getAsset(id), `${name} is referenced and must survive`)

  // Idempotent: a second sweep finds nothing.
  assert.equal((await sweepOrphanedAssets()).deleted, 0)

  // deleteAsset: bytes + row, unknown id is a no-op, and a measured track deletes despite its music_analysis FK.
  assert.equal(await deleteAsset('no-such-id'), false)
  musicAnalysisRepo.upsertMusicAnalysis({ assetId: orphanImported, durationSeconds: 10 })
  assert.equal(await deleteAsset(orphanImported), true, 'the FK from music_analysis must not block deleting a measured file')
  assert.equal(onDisk(orphanImported), false)
  assert.equal(musicAnalysisRepo.getMusicAnalysis(orphanImported), undefined)

  // detachAsset: deletes only what the app made.
  const mine = await asset('generated')
  const theirs = await asset('import')
  await detachAsset(mine)
  await detachAsset(theirs)
  await detachAsset(null)
  assert.equal(getAsset(mine), undefined, 'a generated file goes when detached')
  assert.ok(getAsset(theirs), 'a user import survives being detached')

  // replaceAsset: the owner's pointer moves to the NEW asset before the old one is deleted (never a dangling FK).
  const oldId = await asset('generated')
  const fresh = path.join(root, 'fresh.png')
  fs.writeFileSync(fresh, 'new bytes')
  let oldStillThereInCallback = false
  const created = await replaceAsset(oldId, fresh, (newId) => {
    oldStillThereInCallback = getAsset(oldId) !== undefined && getAsset(newId) !== undefined
  })
  assert.ok(oldStillThereInCallback, 'both exist while the owner repoints')
  assert.equal(getAsset(oldId), undefined)
  assert.equal(created.origin, 'generated', 'replaceAsset defaults to pipeline output')
  assert.ok(onDisk(created.id))

  fs.rmSync(root, { recursive: true, force: true })
  console.log('storage.check.ts: all assertions passed')
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})
