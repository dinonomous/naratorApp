import type { UploadJob } from '~/shared/db/schema'
import * as seriesRepo from '~/shared/db/repository/series'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as rangesRepo from '~/shared/db/repository/chapterRanges'
import * as shortsRepo from '~/shared/db/repository/shorts'
import { parseJson, type Visibility } from './defaults'

export interface JobSteps {
  upload?: 'pending' | 'done' | 'failed'
  captions?: 'pending' | 'done' | 'failed'
  playlists?: Record<string, 'pending' | 'done' | 'failed'>
}

export interface JobView {
  id: number
  connectionId: number
  seriesSlug: string | null
  seriesTitle: string
  sourceKind: UploadJob['sourceKind']
  sourceId: string
  sourceLabel: string
  title: string
  description: string
  tags: string[]
  visibility: Visibility
  scheduledAt: string | null
  madeForKids: boolean
  syntheticContent: boolean | null
  categoryId: string | null
  playlistIds: string[]
  uploadCaptions: boolean
  status: UploadJob['status']
  steps: JobSteps
  progress: number
  remoteId: string | null
  remoteUrl: string | null
  error: string | null
  errorKind: string | null
  createdAt: string
  updatedAt: string
}

function describeSource(job: UploadJob): { seriesTitle: string; sourceLabel: string } {
  const series = job.seriesSlug ? seriesRepo.getSeries(job.seriesSlug) : undefined
  const seriesTitle = series?.title || job.seriesSlug || 'Deleted series'
  if (job.sourceKind === 'chapter') {
    const chapter = chaptersRepo.getChapter(Number(job.sourceId))
    return {
      seriesTitle,
      sourceLabel: chapter ? `Chapter ${chapter.chapterNumber}${chapter.title ? ` — ${chapter.title}` : ''}` : 'Chapter',
    }
  }
  if (job.sourceKind === 'range') {
    const range = rangesRepo.getChapterRange(Number(job.sourceId))
    return { seriesTitle, sourceLabel: range?.label?.trim() || 'Chapter range' }
  }
  if (job.sourceKind === 'recap') return { seriesTitle, sourceLabel: 'Full recap' }
  const short = shortsRepo.getShort(Number(job.sourceId))
  return { seriesTitle, sourceLabel: short?.title ? `Short: ${short.title}` : 'Short' }
}

export function jobView(job: UploadJob): JobView {
  const { seriesTitle, sourceLabel } = describeSource(job)
  return {
    id: job.id,
    connectionId: job.connectionId,
    seriesSlug: job.seriesSlug,
    seriesTitle,
    sourceKind: job.sourceKind,
    sourceId: job.sourceId,
    sourceLabel,
    title: job.title,
    description: job.description,
    tags: parseJson<string[]>(job.tagsJson, []),
    visibility: job.visibility,
    scheduledAt: job.scheduledAt,
    madeForKids: job.madeForKids,
    syntheticContent: job.syntheticContent,
    categoryId: job.categoryId,
    playlistIds: parseJson<string[]>(job.playlistIdsJson, []),
    uploadCaptions: job.uploadCaptions,
    status: job.status,
    steps: parseJson<JobSteps>(job.stepsJson, {}),
    progress: job.progress,
    remoteId: job.remoteId,
    remoteUrl: job.remoteUrl,
    error: job.error,
    errorKind: job.errorKind,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  }
}
