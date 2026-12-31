import * as seriesRepo from '~/shared/db/repository/series'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as rangesRepo from '~/shared/db/repository/chapterRanges'
import * as shortsRepo from '~/shared/db/repository/shorts'
import * as pubRepo from '~/shared/db/repository/publishing'
import { parseShortScript } from '~/features/shorts/script'
import { rangeTiming } from '~/features/video/rangeTiming'
import { youtubeChaptersBlock } from '~/features/video/chapterBlock'
import {
  DEFAULT_CATEGORY_ID,
  EMPTY_DEFAULTS,
  FALLBACK_TEMPLATES,
  fillTemplate,
  isVisibility,
  mergeDefaults,
  parseJson,
  type PublishDefaults,
  type PublishKind,
  type SourceKind,
  type Visibility,
} from './defaults'

export interface UploadSource {
  key: string
  kind: SourceKind
  sourceId: string
  seriesSlug: string
  seriesTitle: string
  label: string
  videoAssetId: string
  title: string
  description: string
  tags: string[]
  categoryId: string
  visibility: Visibility
  madeForKids: boolean
  syntheticContent: boolean | undefined
  playlistIds: string[]
  uploaded?: { jobId: number; remoteId: string; remoteUrl: string | null }
}

const VISIBILITIES: Visibility[] = ['private', 'unlisted', 'public']

function rowToDefaults(row: ReturnType<typeof pubRepo.getPublishDefaults>): PublishDefaults | null {
  if (!row) return null
  return {
    titleTemplate: row.titleTemplate,
    descriptionTemplate: row.descriptionTemplate,
    tags: parseJson<string[] | null>(row.tagsJson, null),
    categoryId: row.categoryId,
    visibility: isVisibility(row.visibility) ? row.visibility : null,
    madeForKids: row.madeForKids,
    syntheticContent: row.syntheticContent,
    playlistIds: parseJson<string[] | null>(row.playlistIdsJson, null),
  }
}

/** Effective defaults for a series+kind (kind row over the series 'default' row). */
export function effectiveDefaults(seriesSlug: string, kind: SourceKind): PublishDefaults {
  const kindRow = rowToDefaults(pubRepo.getPublishDefaults(seriesSlug, kind))
  const generalRow = rowToDefaults(pubRepo.getPublishDefaults(seriesSlug, 'default'))
  return mergeDefaults(kindRow, generalRow)
}

export function linkedPlaylistIds(seriesSlug: string, connectionId?: number): string[] {
  return pubRepo
    .listPlaylistLinks(connectionId)
    .filter((l) => l.seriesSlug === seriesSlug)
    .map((l) => l.playlistId)
}

function buildMetadata(
  seriesSlug: string,
  seriesTitle: string,
  kind: SourceKind,
  vars: Record<string, string>,
  connectionId?: number,
): Pick<UploadSource, 'title' | 'description' | 'tags' | 'categoryId' | 'visibility' | 'madeForKids' | 'syntheticContent' | 'playlistIds'> {
  const defaults = effectiveDefaults(seriesSlug, kind)
  const fallback = FALLBACK_TEMPLATES[kind]
  const titleTemplate = defaults.titleTemplate || fallback.title
  const descriptionTemplate = defaults.descriptionTemplate || fallback.description
  return {
    title: fillTemplate(titleTemplate, vars).trim(),
    description: fillTemplate(descriptionTemplate, vars).trim(),
    tags: defaults.tags ?? [],
    categoryId: defaults.categoryId || DEFAULT_CATEGORY_ID,
    visibility: defaults.visibility && VISIBILITIES.includes(defaults.visibility) ? defaults.visibility : 'private',
    madeForKids: defaults.madeForKids ?? false,
    syntheticContent: defaults.syntheticContent ?? undefined,
    playlistIds: defaults.playlistIds ?? linkedPlaylistIds(seriesSlug, connectionId),
  }
}

/**
 * Every rendered, publishable video across all series: chapters, ranges,
 * recaps and shorts. A range is just another source kind in the same pipeline.
 */
const rangeChaptersCache = new Map<string, Promise<string>>()

/** Timestamped chapter list for a range's description, measured from the rendered videos (cached per render). */
function rangeChaptersBlock(range: Parameters<typeof rangeTiming>[0], plain: string): Promise<string> {
  const key = [
    range.videoAssetId ?? '',
    range.chapterIdsJson,
    range.videoIntroKey ?? '',
    range.introKey ?? '',
    range.outroText ?? '',
    plain,
  ].join(':')
  let pending = rangeChaptersCache.get(key)
  if (!pending) {
    pending = rangeTiming(range)
      .then((timing) => youtubeChaptersBlock(timing.markers, timing.total) || plain)
      .catch(() => plain)
    rangeChaptersCache.set(key, pending)
  }
  return pending
}

export async function buildSources(connectionId?: number): Promise<UploadSource[]> {
  const out: UploadSource[] = []
  const doneByConnection = new Map<string, { jobId: number; remoteId: string; remoteUrl: string | null }>()
  const doneAny = new Map<string, { jobId: number; remoteId: string; remoteUrl: string | null }>()
  for (const job of pubRepo.listUploadJobs()) {
    if (job.status === 'done' && job.remoteId) {
      const sourceKey = `${job.sourceKind}:${job.sourceId}`
      const entry = { jobId: job.id, remoteId: job.remoteId, remoteUrl: job.remoteUrl }
      const scoped = `${job.connectionId}:${sourceKey}`
      if (!doneByConnection.has(scoped)) doneByConnection.set(scoped, entry)
      if (!doneAny.has(sourceKey)) doneAny.set(sourceKey, entry)
    }
  }

  for (const s of seriesRepo.listSeries()) {
    const seriesSlug = s.slug
    const seriesTitle = s.title || s.slug
    const chapters = chaptersRepo.listChaptersBySeries(seriesSlug).sort((a, b) => a.chapterNumber - b.chapterNumber)
    const chaptersByNumber = new Map(chapters.map((c) => [c.id, c]))

    const add = (source: Omit<UploadSource, 'key' | 'uploaded'>) => {
      const key = `${source.kind}:${source.sourceId}`
      const uploaded = connectionId !== undefined ? doneByConnection.get(`${connectionId}:${key}`) : doneAny.get(key)
      out.push({ ...source, key, uploaded })
    }

    for (const c of chapters) {
      if (!c.videoAssetId) continue
      const chapterTitle = c.title?.trim() ?? ''
      const vars = {
        series: seriesTitle,
        chapter: String(c.chapterNumber),
        chapterTitle,
        chapterTitleSuffix: chapterTitle ? ` — ${chapterTitle}` : '',
        first: String(c.chapterNumber),
        last: String(c.chapterNumber),
        chapters: `Chapter ${c.chapterNumber}`,
        rangeLabel: `Chapter ${c.chapterNumber}`,
        shortTitle: chapterTitle || `Chapter ${c.chapterNumber}`,
        postCopy: '',
      }
      add({
        kind: 'chapter',
        sourceId: String(c.id),
        seriesSlug,
        seriesTitle,
        label: `Chapter ${c.chapterNumber}${chapterTitle ? ` — ${chapterTitle}` : ''}`,
        videoAssetId: c.videoAssetId,
        ...buildMetadata(seriesSlug, seriesTitle, 'chapter', vars, connectionId),
      })
    }

    for (const range of rangesRepo.listChapterRangesBySeries(seriesSlug)) {
      if (!range.videoAssetId) continue
      let ids: number[] = []
      try {
        ids = JSON.parse(range.chapterIdsJson) as number[]
      } catch {
        ids = []
      }
      const members = ids
        .map((id) => chaptersByNumber.get(id))
        .filter((c): c is NonNullable<typeof c> => Boolean(c))
        .sort((a, b) => a.chapterNumber - b.chapterNumber)
      const first = members[0]?.chapterNumber ?? ''
      const last = members[members.length - 1]?.chapterNumber ?? ''
      const rangeLabel = range.label?.trim() || `Chapters ${first}–${last}`
      const plainChapters = members.map((c) => `Chapter ${c.chapterNumber}${c.title ? ` — ${c.title}` : ''}`).join('\n')
      const vars = {
        series: seriesTitle,
        chapter: String(first),
        chapterTitle: '',
        chapterTitleSuffix: '',
        first: String(first),
        last: String(last),
        chapters: await rangeChaptersBlock(range, plainChapters),
        rangeLabel,
        shortTitle: rangeLabel,
        postCopy: '',
      }
      add({
        kind: 'range',
        sourceId: String(range.id),
        seriesSlug,
        seriesTitle,
        label: rangeLabel,
        videoAssetId: range.videoAssetId,
        ...buildMetadata(seriesSlug, seriesTitle, 'range', vars, connectionId),
      })
    }

    if (s.fullRecapAssetId) {
      const vars = {
        series: seriesTitle,
        chapter: '',
        chapterTitle: '',
        chapterTitleSuffix: '',
        first: '',
        last: '',
        chapters: '',
        rangeLabel: 'Full Recap',
        shortTitle: 'Full Recap',
        postCopy: '',
      }
      add({
        kind: 'recap',
        sourceId: seriesSlug,
        seriesSlug,
        seriesTitle,
        label: 'Full recap',
        videoAssetId: s.fullRecapAssetId,
        ...buildMetadata(seriesSlug, seriesTitle, 'recap', vars, connectionId),
      })
    }

    for (const short of shortsRepo.listShortsBySeries(seriesSlug)) {
      if (!short.videoAssetId) continue
      const script = parseShortScript(short.script)
      const vars = {
        series: seriesTitle,
        chapter: '',
        chapterTitle: '',
        chapterTitleSuffix: '',
        first: '',
        last: '',
        chapters: '',
        rangeLabel: short.title || 'Short',
        shortTitle: short.title || 'Short',
        postCopy: script.postCopy || '',
      }
      add({
        kind: 'short',
        sourceId: String(short.id),
        seriesSlug,
        seriesTitle,
        label: `Short: ${short.title || `#${short.id}`}`,
        videoAssetId: short.videoAssetId,
        ...buildMetadata(seriesSlug, seriesTitle, 'short', vars, connectionId),
      })
    }
  }
  return out
}

export async function findSource(kind: SourceKind, sourceId: string, connectionId?: number): Promise<UploadSource | undefined> {
  return (await buildSources(connectionId)).find((s) => s.kind === kind && s.sourceId === sourceId)
}

/** Save the draft's metadata as the series default for its kind. Omitted fields are left untouched. */
export function saveAsDefault(
  seriesSlug: string,
  kind: PublishKind,
  input: {
    titleTemplate?: string | null
    descriptionTemplate?: string | null
    tags?: string[] | null
    categoryId?: string | null
    visibility?: Visibility | null
    madeForKids?: boolean | null
    syntheticContent?: boolean | null
    playlistIds?: string[] | null
  },
): void {
  const patch: Partial<{
    titleTemplate: string | null
    descriptionTemplate: string | null
    tagsJson: string | null
    categoryId: string | null
    visibility: string | null
    madeForKids: boolean | null
    syntheticContent: boolean | null
    playlistIdsJson: string | null
  }> = {}
  if (input.titleTemplate !== undefined) patch.titleTemplate = input.titleTemplate
  if (input.descriptionTemplate !== undefined) patch.descriptionTemplate = input.descriptionTemplate
  if (input.tags !== undefined) patch.tagsJson = input.tags ? JSON.stringify(input.tags) : null
  if (input.categoryId !== undefined) patch.categoryId = input.categoryId
  if (input.visibility !== undefined) patch.visibility = input.visibility
  if (input.madeForKids !== undefined) patch.madeForKids = input.madeForKids
  if (input.syntheticContent !== undefined) patch.syntheticContent = input.syntheticContent
  if (input.playlistIds !== undefined) patch.playlistIdsJson = input.playlistIds ? JSON.stringify(input.playlistIds) : null
  pubRepo.setPublishDefaults(seriesSlug, kind, patch)
}

export { EMPTY_DEFAULTS }
