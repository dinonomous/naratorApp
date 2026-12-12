import { Notification } from 'electron'
import log from '~/core/logger'
import { agentQueue } from '~/shared/llm/agentQueue'
import * as repo from '~/shared/db/repository/seriesJobs'
import { fallbackDecisions, parseFallbackPolicy } from './fallbackPolicy'

/** Plan 37 J4: acts on fallbackPolicy's verdict for the requests of job-started runs. One tick every 30 s. */

const notified = new Set<string>()

function tick(): void {
  const list = agentQueue.list()
  const policyBySlug = new Map<string, ReturnType<typeof parseFallbackPolicy> | null>()
  const policyOf = (slug?: string) => {
    if (!slug) return null
    if (!policyBySlug.has(slug)) {
      const job = repo.getOpenSeriesJob(slug)
      policyBySlug.set(slug, job?.startedBy ? parseFallbackPolicy(JSON.parse(job.policy) as Record<string, unknown>) : null)
    }
    return policyBySlug.get(slug) ?? null
  }
  const byId = new Map(list.map((r) => [r.id, r]))
  for (const id of notified) if (!byId.has(id)) notified.delete(id)
  const { notify, answer } = fallbackDecisions(
    Date.now() - agentQueue.lastActivityAt(),
    list.map((r) => ({ id: r.id, waitedMs: r.waitingSeconds * 1000, policy: policyOf(r.scope.seriesSlug) })),
    notified,
  )
  for (const id of notify) {
    const r = byId.get(id)!
    notified.add(id)
    const what = `${r.label} request for ${r.scope.seriesSlug ?? 'a series'}${r.scope.chapterNumber ? ` chapter ${r.scope.chapterNumber}` : ''}`
    log.warn(`[series job] ${what} has waited ${Math.round(r.waitingSeconds / 60)} min for an agent`)
    if (Notification.isSupported())
      new Notification({
        title: 'Narrator is waiting for your agent',
        body: `The ${what} has had no answer for ${Math.round(r.waitingSeconds / 60)} minutes.`,
      }).show()
  }
  for (const id of answer) {
    const r = byId.get(id)!
    log.warn(
      `[series job] no agent has called for the fallback window: answering ${r.label} (${r.scope.seriesSlug} ch ${r.scope.chapterNumber ?? '?'}) with the ${r.slot} slot's API model`,
    )
    agentQueue
      .answerByFallback(id)
      .then((done) => log.info(`[series job] ${r.label} ${id}: ${done ? 'answered by the API model' : 'left to the agent'}`))
      .catch((err) => log.error(`[series job] API fallback for ${r.label} ${id} failed, it keeps waiting for an agent:`, err))
  }
}

let timer: NodeJS.Timeout | undefined

export function startFallbackMonitor(): void {
  timer ??= setInterval(() => {
    try {
      tick()
    } catch (err) {
      log.error('[series job] fallback monitor failed:', err)
    }
  }, 30_000)
  timer.unref()
}
