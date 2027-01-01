import { Notification, powerMonitor } from 'electron'
import log from '~/core/logger'
import { navigate } from '~/core/navigation'
import { SMOKE } from '~/core/smokeMode'
import * as seriesRepo from '~/shared/db/repository/series'
import * as syncsRepo from '~/shared/db/repository/seriesSyncs'
import type { Series } from '~/shared/db/schema'
import { sources } from '~/features/sources/registry'
import { libraryUpdateSettings } from './pollSettings'
import { dueSlugs, STARTUP_DELAY_MS, TICK_INTERVAL_MS } from './syncPlan'
import { syncSeriesChapters } from './syncSeries'

/**
 * Background chapter check (Settings → Library updates). Metadata only: calls
 * the source adapters' getChapters, registers new chapter stubs, and notifies.
 * Never pulls images or runs the pipeline. One series at a time; per-series
 * failures back off via syncPlan; paused on battery when the user asked.
 */

let running = false
let timer: NodeJS.Timeout | undefined
let openWindow: () => void = () => {}
// Keep shown notifications referenced: Electron drops their click delegate once the JS wrapper is GC'd.
const liveNotifications = new Set<Notification>()

export function initSeriesPoller(opts: { openWindow: () => void }): void {
  if (SMOKE) return
  openWindow = opts.openWindow
  const tick = () => void runDueChecks().catch((err) => log.warn('[sync] poll tick failed:', err))
  setTimeout(tick, STARTUP_DELAY_MS).unref()
  timer ??= setInterval(tick, TICK_INTERVAL_MS)
  timer.unref()
  // A laptop waking up is the moment its checks are most likely overdue.
  powerMonitor.on('resume', () => setTimeout(tick, 5_000).unref())
  powerMonitor.on('on-ac', () => setTimeout(tick, 30_000).unref())
}

export interface CheckSummary {
  checked: number
  newChapters: number
  failed: number
  busy: boolean
}

export async function runDueChecks(force = false): Promise<CheckSummary> {
  if (running) return { checked: 0, newChapters: 0, failed: 0, busy: true }
  const settings = libraryUpdateSettings()
  if (!force && (!settings.autoCheck || (settings.pauseOnBattery && powerMonitor.isOnBatteryPower()))) {
    return { checked: 0, newChapters: 0, failed: 0, busy: false }
  }
  running = true
  try {
    const sourceIds = new Set(sources.map((s) => s.id))
    const linked = new Map(
      seriesRepo
        .listSeries()
        .filter((s): s is Series & { sourceId: string; sourceExternalId: string } =>
          Boolean(s.sourceId && s.sourceExternalId && sourceIds.has(s.sourceId)),
        )
        .map((s) => [s.slug, s]),
    )
    if (linked.size === 0) return { checked: 0, newChapters: 0, failed: 0, busy: false }
    const syncs = new Map(syncsRepo.listSeriesSyncs().map((row) => [row.seriesSlug, row]))
    const allSlugs = [...linked.keys()]
    // "Check now" (tray / Settings) checks every watched series, not only the ones whose timer is due.
    const slugs = force
      ? allSlugs.filter((slug) => syncs.get(slug)?.watched ?? true)
      : dueSlugs(allSlugs, (slug) => syncs.get(slug), Date.now())
    let checked = 0
    let newChapters = 0
    let failed = 0
    for (const slug of slugs) {
      try {
        const result = await syncSeriesChapters(slug)
        checked++
        if (result.registered.length) {
          newChapters += result.registered.length
          notifyNewChapters(linked.get(slug)!, result.registered)
        }
      } catch (err) {
        failed++
        log.warn(`[sync] ${slug}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    return { checked, newChapters, failed, busy: false }
  } finally {
    running = false
  }
}

function notifyNewChapters(series: Series, numbers: number[]): void {
  if (!Notification.isSupported()) return
  const sorted = [...numbers].sort((a, b) => a - b)
  const shown = sorted.slice(0, 3).join(', ')
  const more = sorted.length > 3 ? ` +${sorted.length - 3}` : ''
  const sourceName = sources.find((s) => s.id === series.sourceId)?.name ?? 'source'
  const notification = new Notification({
    title: `New chapter${sorted.length === 1 ? '' : 's'} — ${series.title || series.slug}`,
    body: `${sourceName} · chapter ${shown}${more}`,
  })
  const cleanup = () => liveNotifications.delete(notification)
  liveNotifications.add(notification)
  notification.on('click', () => {
    cleanup()
    openWindow()
    navigate(`/library/series/chapters?slug=${encodeURIComponent(series.slug)}`)
  })
  notification.on('close', cleanup)
  setTimeout(cleanup, 10 * 60 * 1000).unref()
  notification.show()
}
