/**
 * Repo-level checks for the publishing tables (cache, sync stamps, playlist
 * links, defaults, upload jobs) against the real migrations in an in-memory
 * SQLite database — same pattern as db.check.ts, no electron.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import * as schema from '../../main/shared/db/schema'
import { setDb } from '../../main/shared/db/connection'
import * as connRepo from '../../main/shared/db/repository/connectors'
import * as pubRepo from '../../main/shared/db/repository/publishing'

function findMigrationsFolder(): string {
  let dir = __dirname
  for (let i = 0; i < 10; i++) {
    const candidate = path.join(dir, 'drizzle')
    if (fs.existsSync(path.join(candidate, 'meta'))) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error(`could not locate the drizzle/ migrations folder from ${__dirname}`)
}

const sqlite = new Database(':memory:')
const db = drizzle(sqlite, { schema })
setDb(db)
migrate(db, { migrationsFolder: findMigrationsFolder() })
sqlite.pragma('foreign_keys = ON')

function main() {
  sqlite.exec(`INSERT INTO series (slug,title) VALUES ('s','Series S')`)
  const conn = connRepo.insertConnection({ connectorId: 'youtube', label: 'Chan', remoteId: 'UC1' })

  // cache + sync upsert
  pubRepo.replaceCache(conn.id, 'youtube', 'videos', [{ id: 'v1', data: '{"id":"v1"}' }], '2026-01-01T00:00:00.000Z')
  assert.equal(pubRepo.listCache(conn.id, 'videos').length, 1)
  assert.equal(pubRepo.listCache(conn.id, 'videos')[0].remoteId, 'v1')
  assert.equal(pubRepo.getSync(conn.id, 'videos')?.syncedAt, '2026-01-01T00:00:00.000Z')
  pubRepo.replaceCache(conn.id, 'youtube', 'videos', [{ id: 'v2', data: '{"id":"v2"}' }], '2026-01-01T01:00:00.000Z')
  assert.deepEqual(
    pubRepo.listCache(conn.id, 'videos').map((r) => r.remoteId),
    ['v2'],
  )
  pubRepo.setSyncError(conn.id, 'videos', 'boom')
  assert.equal(pubRepo.getSync(conn.id, 'videos')?.error, 'boom')
  assert.equal(pubRepo.getSync(conn.id, 'videos')?.syncedAt, '2026-01-01T01:00:00.000Z')
  pubRepo.invalidateSyncs(conn.id, 'videos')
  assert.equal(pubRepo.getSync(conn.id, 'videos'), undefined)

  // playlist links many-to-many + idempotent link
  pubRepo.linkPlaylist({ seriesSlug: 's', connectionId: conn.id, playlistId: 'PL1' })
  pubRepo.linkPlaylist({ seriesSlug: 's', connectionId: conn.id, playlistId: 'PL1' })
  assert.equal(pubRepo.listPlaylistLinks(conn.id).length, 1)
  pubRepo.unlinkPlaylist('s', conn.id, 'PL1')
  assert.equal(pubRepo.listPlaylistLinks(conn.id).length, 0)

  // defaults: partial updates preserve earlier fields
  pubRepo.setPublishDefaults('s', 'range', { titleTemplate: 'Range {series}' })
  pubRepo.setPublishDefaults('s', 'range', { tagsJson: '["a","b"]', visibility: 'unlisted' })
  const defaults = pubRepo.getPublishDefaults('s', 'range')
  assert.equal(defaults?.titleTemplate, 'Range {series}')
  assert.equal(defaults?.tagsJson, '["a","b"]')
  assert.equal(defaults?.visibility, 'unlisted')

  // upload jobs queue lifecycle
  const job = pubRepo.insertUploadJob({
    connectionId: conn.id,
    seriesSlug: 's',
    sourceKind: 'chapter',
    sourceId: '1',
    videoAssetId: 'asset-1',
    title: 'Chapter 1',
    idempotencyKey: 'key-1',
  })
  assert.equal(job.status, 'draft')
  assert.equal(pubRepo.nextQueuedUploadJob(), undefined)
  pubRepo.updateUploadJob(job.id, { status: 'queued' })
  assert.equal(pubRepo.nextQueuedUploadJob()?.id, job.id)
  pubRepo.updateUploadJob(job.id, { status: 'uploading', progress: 42 })
  assert.equal(pubRepo.reclaimInterruptedUploads(), 1)
  assert.equal(pubRepo.getUploadJob(job.id)?.status, 'failed')
  assert.match(pubRepo.getUploadJob(job.id)?.error ?? '', /Interrupted/)
  assert.equal(pubRepo.listUploadJobs(conn.id).length, 1)

  // an interrupted connector capability is reclaimed so its idempotency key can be retried
  connRepo.insertPublication({ connectionId: conn.id, capability: 'publishVideo', idempotencyKey: 'pub-interrupted', input: '{}' })
  assert.equal(connRepo.findPublicationByKey('pub-interrupted')?.status, 'running')
  assert.equal(connRepo.reclaimInterruptedPublications(), 1)
  assert.equal(connRepo.findPublicationByKey('pub-interrupted')?.status, 'failed')

  // deleting the connection cascades cache/syncs/links/jobs
  pubRepo.replaceCache(conn.id, 'youtube', 'playlists', [{ id: 'PL1', data: '{}' }], '2026-01-01T00:00:00.000Z')
  pubRepo.linkPlaylist({ seriesSlug: 's', connectionId: conn.id, playlistId: 'PL1' })
  connRepo.deleteConnection(conn.id)
  assert.equal(pubRepo.listCache(conn.id, 'playlists').length, 0)
  assert.equal(pubRepo.listUploadJobs(conn.id).length, 0)
  assert.equal(pubRepo.listPlaylistLinks(conn.id).length, 0)

  console.log('publishingDb: ok')
}

main()
