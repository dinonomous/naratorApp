import { EventEmitter } from 'node:events'
import log from '~/core/logger'
import * as pubRepo from '~/shared/db/repository/publishing'
import * as rangesRepo from '~/shared/db/repository/chapterRanges'
import { resolvePath } from '~/shared/storage'
import type { UploadJob } from '~/shared/db/schema'
import { invokeCapability } from '~/features/connectors/service'
import { ConnectorError } from '~/features/connectors/types'
import { rangeTiming } from '~/features/video/rangeTiming'
import { chapterSubtitleCues } from '~/features/video/subtitles'
import { toSrt } from '~/features/video/srt'
import { parseJson } from './defaults'
import { jobView, type JobSteps, type JobView } from './view'

/**
 * Serialized upload worker. One upload at a time app-wide (bandwidth and quota),
 * state is persisted in `upload_jobs`, and the UI follows a change event stream
 * instead of polling. A job with a remoteId (upload succeeded, playlist step
 * failed) retries only the remaining playlist steps.
 */
const events = new EventEmitter()
events.setMaxListeners(50)

type JobsListener = (jobs: JobView[]) => void

export function listJobViews(): JobView[] {
  return pubRepo.listUploadJobs().map(jobView)
}

export function onUploadJobsChanged(listener: JobsListener): () => void {
  events.on('jobs', listener)
  return () => events.off('jobs', listener)
}

export function emitJobsChanged(): void {
  events.emit('jobs', listJobViews())
}

let processing = false
let current: { jobId: number; controller: AbortController } | null = null

export function kickUploadQueue(): void {
  void runQueue().catch((err) => log.error('[publishing] upload queue failed:', err))
}

export function resumeUploadQueue(): void {
  kickUploadQueue()
}

export function cancelUploadJob(jobId: number): void {
  if (current?.jobId === jobId) current.controller.abort()
}

async function runQueue(): Promise<void> {
  if (processing) return
  processing = true
  try {
    for (;;) {
      const job = pubRepo.nextQueuedUploadJob()
      if (!job) break
      await processJob(job)
    }
  } finally {
    processing = false
  }
}

/** The timed SRT for this job's source, generated at upload time from the measured video timings. */
async function captionSrt(job: UploadJob): Promise<string | null> {
  if (job.sourceKind === 'range') {
    const range = rangesRepo.getChapterRange(Number(job.sourceId))
    if (!range) return null
    const timing = await rangeTiming(range)
    return timing.cues.length ? toSrt(timing.cues) : null
  }
  if (job.sourceKind === 'chapter') {
    const timed = await chapterSubtitleCues(Number(job.sourceId))
    return timed.cues.length ? toSrt(timed.cues) : null
  }
  return null
}

async function processJob(job: UploadJob): Promise<void> {
  const controller = new AbortController()
  current = { jobId: job.id, controller }
  const steps = parseJson<JobSteps>(job.stepsJson, {})
  steps.playlists = steps.playlists ?? {}

  const save = (patch: Parameters<typeof pubRepo.updateUploadJob>[1], emit = true) => {
    pubRepo.updateUploadJob(job.id, { ...patch, stepsJson: JSON.stringify(steps) })
    if (emit) emitJobsChanged()
  }

  let lastProgress = -1
  const onProgress = (percent: number) => {
    const pct = Math.max(0, Math.min(100, Math.round(percent)))
    if (pct === lastProgress) return
    lastProgress = pct
    save({ progress: pct })
  }

  try {
    save({ status: 'uploading', error: null, errorKind: null, progress: job.remoteId ? 100 : 0 })

    let remoteId = job.remoteId
    let remoteUrl = job.remoteUrl

    if (!remoteId) {
      const videoPath = resolvePath(job.videoAssetId)
      if (!videoPath) throw new ConnectorError('rejected', 'The source video file is missing (it was re-rendered or deleted).')
      const result = (await invokeCapability({
        connectionId: job.connectionId,
        capability: 'publishVideo',
        idempotencyKey: `job:${job.id}:upload`,
        signal: controller.signal,
        onProgress,
        input: {
          videoPath,
          title: job.title,
          description: job.description,
          tags: parseJson<string[]>(job.tagsJson, []),
          visibility: job.visibility,
          ...(job.scheduledAt ? { scheduledAt: job.scheduledAt } : {}),
          ...(job.categoryId ? { categoryId: job.categoryId } : {}),
          madeForKids: job.madeForKids,
          ...(job.syntheticContent === null ? {} : { syntheticContent: job.syntheticContent }),
        },
      })) as { remoteId: string; url: string }
      remoteId = result.remoteId
      remoteUrl = result.url
      steps.upload = 'done'
      save({ remoteId, remoteUrl, progress: 100 })
    } else {
      if (!steps.upload) steps.upload = 'done'
      // Retrying after the video is already on YouTube: push the draft's current metadata so edits are applied.
      await invokeCapability({
        connectionId: job.connectionId,
        capability: 'updateMetadata',
        signal: controller.signal,
        input: {
          remoteId,
          title: job.title,
          description: job.description,
          tags: parseJson<string[]>(job.tagsJson, []),
          visibility: job.visibility,
          ...(job.scheduledAt ? { scheduledAt: job.scheduledAt } : {}),
          ...(job.categoryId ? { categoryId: job.categoryId } : {}),
          madeForKids: job.madeForKids,
          ...(job.syntheticContent === null ? {} : { syntheticContent: job.syntheticContent }),
        },
      })
    }

    if (job.uploadCaptions && steps.captions !== 'done') {
      try {
        const srt = await captionSrt(job)
        if (!srt) throw new ConnectorError('rejected', 'No timed narration is available for captions.')
        await invokeCapability({
          connectionId: job.connectionId,
          capability: 'uploadCaption',
          idempotencyKey: `job:${job.id}:caption`,
          signal: controller.signal,
          input: { remoteId, language: 'en', name: 'English', srt },
        })
        steps.captions = 'done'
        save({})
      } catch (err) {
        steps.captions = 'failed'
        throw err
      }
    }

    const playlistIds = parseJson<string[]>(job.playlistIdsJson, [])
    for (const playlistId of playlistIds) {
      if (steps.playlists![playlistId] === 'done') continue
      try {
        await invokeCapability({
          connectionId: job.connectionId,
          capability: 'addToPlaylist',
          idempotencyKey: `job:${job.id}:playlist:${playlistId}`,
          signal: controller.signal,
          input: { remoteId, playlistId },
        })
        steps.playlists![playlistId] = 'done'
        save({})
      } catch (err) {
        steps.playlists![playlistId] = 'failed'
        throw err
      }
    }

    save({ status: 'done', progress: 100, remoteId, remoteUrl, error: null, errorKind: null })
    // The cached channel video list is now stale; the page will refresh it on its next load.
    pubRepo.invalidateSyncs(job.connectionId, 'videos')
    emitJobsChanged()
  } catch (err) {
    const ce = err instanceof ConnectorError ? err : new ConnectorError('network', err instanceof Error ? err.message : String(err))
    const cancelled = controller.signal.aborted
    save({
      status: 'failed',
      error: cancelled ? 'Upload cancelled.' : ce.message,
      errorKind: cancelled ? 'cancelled' : ce.kind,
    })
  } finally {
    current = null
  }
}
