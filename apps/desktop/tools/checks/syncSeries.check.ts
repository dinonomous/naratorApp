/**
 * Pins the sync core against a real migrated SQLite (syncRunner.ts wired to
 * the actual repositories): concurrent calls for one series share one fetch
 * and insert once, a success clears previous failures, and a failure records
 * the error and fail count.
 */
import assert from 'node:assert/strict'
import { openMemoryDb } from './memoryDb'
import * as seriesRepo from '../../main/shared/db/repository/series'
import * as chaptersRepo from '../../main/shared/db/repository/chapters'
import * as syncsRepo from '../../main/shared/db/repository/seriesSyncs'
import { createSingleFlight, syncNow, type SyncChapterInput, type SyncDeps } from '../../main/features/library/syncRunner'

async function main() {
  const { sqlite } = openMemoryDb()
  sqlite.pragma('foreign_keys = ON')
  seriesRepo.insertSeries({ slug: 's', title: 'S', sourceId: 'webtoons', sourceExternalId: '1' })

  function makeDeps(fetchChapters: () => Promise<SyncChapterInput[]>, clock = () => 1000): SyncDeps {
    return {
      fetchChapters,
      existingNumbers: () => chaptersRepo.listChaptersBySeries('s').map((c) => c.chapterNumber),
      insertChapter: (ch) => {
        chaptersRepo.insertChapter({ seriesSlug: 's', chapterNumber: ch.number, sourceUrl: ch.viewerUrl, title: ch.title })
      },
      recordSuccess: (atMs) => {
        syncsRepo.recordSyncSuccess('s', { atMs })
      },
      recordFailure: (atMs, error) => {
        syncsRepo.recordSyncFailure('s', { atMs, error })
      },
      now: clock,
    }
  }

  // A failure records the error and increments failCount, and rejects to the caller.
  await assert.rejects(
    syncNow(
      makeDeps(async () => {
        throw new Error('timeout')
      }),
    ),
    /timeout/,
  )
  let row = syncsRepo.getSeriesSync('s')!
  assert.equal(row.failCount, 1)
  assert.equal(row.lastError, 'timeout')

  // Two concurrent calls share one fetch, register the new chapters once, and success clears failures.
  let fetches = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const source: SyncChapterInput[] = [
    { number: 2, viewerUrl: 'u2', title: 'two' },
    { number: 1, viewerUrl: 'u1', title: '' },
    { number: 2, viewerUrl: 'u2', title: 'two' },
  ]
  const deps = makeDeps(
    async () => {
      fetches++
      await gate
      return source
    },
    () => 5000,
  )
  const single = createSingleFlight()
  const sync = () => single('s', () => syncNow(deps))
  const first = sync()
  const second = sync()
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(fetches, 1, 'concurrent calls share one fetch')
  assert.deepEqual(a.registered, [1, 2], 'duplicate source number registers once')
  assert.equal(a.alreadyPresent, 1)
  assert.deepEqual(b, a)
  assert.deepEqual(
    chaptersRepo.listChaptersBySeries('s').map((c) => c.chapterNumber),
    [1, 2],
  )
  row = syncsRepo.getSeriesSync('s')!
  assert.equal(row.failCount, 0, 'a success resets the failure count')
  assert.equal(row.lastError, null)
  assert.equal(row.lastCheckedAtMs, 5000)

  // After the shared promise settles, the next call fetches again and finds everything already present.
  const again = await sync()
  assert.equal(fetches, 2)
  assert.deepEqual(again.registered, [])
  assert.equal(again.alreadyPresent, 3)

  // A rejected task is evicted from single-flight: the next call must fetch again, not get the cached rejection.
  let failFetches = 0
  const flakyDeps = makeDeps(async () => {
    failFetches++
    if (failFetches === 1) throw new Error('network down')
    return [{ number: 3, viewerUrl: 'u3', title: 'three' }]
  })
  const syncFlaky = () => single('s', () => syncNow(flakyDeps))
  await assert.rejects(syncFlaky(), /network down/)
  assert.equal(syncsRepo.getSeriesSync('s')!.failCount, 1)
  const recovered = await syncFlaky()
  assert.equal(failFetches, 2, 'a rejected sync is evicted from single-flight')
  assert.deepEqual(recovered.registered, [3])

  console.log('sync series check passed')
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
