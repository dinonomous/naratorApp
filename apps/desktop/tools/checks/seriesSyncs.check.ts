/**
 * Pins the series_syncs repository against a real migrated SQLite: success
 * resets the failure count, failure increments it, toggling watch never
 * loses the check timestamps, and deleting a series removes its sync row.
 */
import assert from 'node:assert/strict'
import { openMemoryDb } from './memoryDb'
import * as seriesRepo from '../../main/shared/db/repository/series'
import * as syncsRepo from '../../main/shared/db/repository/seriesSyncs'

const { sqlite } = openMemoryDb()
sqlite.pragma('foreign_keys = ON')

seriesRepo.insertSeries({ slug: 'a', title: 'A', sourceId: 'webtoons', sourceExternalId: '1' })
seriesRepo.insertSeries({ slug: 'b', title: 'B' })

assert.equal(syncsRepo.getSeriesSync('a'), undefined, 'no row = never checked')
assert.equal(syncsRepo.listSeriesSyncs().length, 0)

let row = syncsRepo.recordSyncSuccess('a', { atMs: 1000, lastSeenChapter: 12 })
assert.equal(row.watched, true)
assert.equal(row.lastCheckedAtMs, 1000)
assert.equal(row.failCount, 0)
assert.equal(row.lastSeenChapter, 12)

row = syncsRepo.recordSyncFailure('a', { atMs: 2000, error: 'timeout' })
assert.equal(row.failCount, 1)
assert.equal(row.lastError, 'timeout')
assert.equal(row.lastSuccessAtMs, 1000, 'last success survives a failure')

row = syncsRepo.recordSyncFailure('a', { atMs: 3000, error: 'still down' })
assert.equal(row.failCount, 2)

row = syncsRepo.setSeriesWatched('a', false)
assert.equal(row.watched, false)
assert.equal(row.failCount, 2, 'toggling watch keeps check state')

row = syncsRepo.recordSyncSuccess('a', { atMs: 4000, lastSeenChapter: 13 })
assert.equal(row.failCount, 0)
assert.equal(row.lastError, null)
assert.equal(row.watched, false, 'a background result never flips the user opt-out')

// An unseen series toggled on writes a fresh row (never checked).
row = syncsRepo.setSeriesWatched('b', true)
assert.equal(row.watched, true)
assert.equal(row.lastCheckedAtMs, null)

seriesRepo.deleteSeries('a')
assert.equal(syncsRepo.getSeriesSync('a'), undefined, 'series delete cascades to its sync row')
assert.equal(syncsRepo.listSeriesSyncs().length, 1)

console.log('series syncs check passed')
