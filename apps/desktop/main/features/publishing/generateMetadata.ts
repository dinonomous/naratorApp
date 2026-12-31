import * as pubRepo from '~/shared/db/repository/publishing'
import * as seriesRepo from '~/shared/db/repository/series'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as rangesRepo from '~/shared/db/repository/chapterRanges'
import * as shortsRepo from '~/shared/db/repository/shorts'
import { LLMService } from '~/shared/llm/llmService'
import { withUsageScope } from '~/shared/llm/usageTracker'
import { rangeTiming } from '~/features/video/rangeTiming'
import { youtubeChaptersBlock } from '~/features/video/chapterBlock'
import { parseShortScript } from '~/features/shorts/script'
import { parseJson } from './defaults'
import { buildMetadataPrompt, PublishMetadataSchema, type MetadataReference } from './prompts/metadata'
import type { UploadSource } from './sources'

function tagsLength(tags: string[]): number {
  return tags.reduce((sum, tag, i) => sum + tag.length + (tag.includes(' ') ? 2 : 0) + (i > 0 ? 1 : 0), 0)
}

function fitTags(raw: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const tag = item.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim()
    const key = tag.toLowerCase()
    if (!tag || seen.has(key)) continue
    seen.add(key)
    if (tagsLength([...out, tag]) > 500) continue
    out.push(tag)
    if (out.length >= 15) break
  }
  return out
}

/** Keep the user's required series-in-title rule even if the model slips. */
function ensureSeriesInTitle(title: string, seriesTitle: string): string {
  const clean = title.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim()
  if (clean.toLowerCase().includes(seriesTitle.toLowerCase())) return clean.slice(0, 100).trim()
  const suffix = ` | ${seriesTitle}`
  const room = Math.max(1, 100 - suffix.length)
  return `${clean.slice(0, room).trim()}${suffix}`.slice(0, 100).trim()
}

export interface GenerateMetadataInput {
  source: UploadSource
  current: { title: string; description: string; tags: string[] }
  /** Editing this job: exclude its own metadata from the style references. */
  jobId?: number
  userMessage?: string
  signal?: AbortSignal
}

export async function generatePublishMetadata(
  input: GenerateMetadataInput,
): Promise<{ title: string; description: string; tags: string[] }> {
  const { source } = input
  const series = seriesRepo.getSeries(source.seriesSlug)

  let sourceDetails = `${source.seriesTitle} — ${source.label}`
  let chapterBlock: string | undefined
  if (source.kind === 'chapter') {
    const chapter = chaptersRepo.getChapter(Number(source.sourceId))
    if (chapter) {
      const narration = chapter.title ? ` — ${chapter.title}` : ''
      sourceDetails = `Chapter ${chapter.chapterNumber}${narration} of ${source.seriesTitle}`
    }
  } else if (source.kind === 'range') {
    const range = rangesRepo.getChapterRange(Number(source.sourceId))
    if (range) {
      try {
        const timing = await rangeTiming(range)
        const chapters = timing.chapters
          .map((c) => `Chapter ${c.chapter.chapterNumber}${c.chapter.title ? ` — ${c.chapter.title}` : ''}`)
          .join('; ')
        sourceDetails = `Range video (${source.label}) covering ${timing.chapters.length} chapter(s): ${chapters}`
        const block = youtubeChaptersBlock(timing.markers, timing.total)
        if (block) chapterBlock = block
      } catch {
        sourceDetails = `Range video (${source.label}) of ${source.seriesTitle}`
      }
    }
  } else if (source.kind === 'short') {
    const short = shortsRepo.getShort(Number(source.sourceId))
    if (short) {
      const postCopy = parseShortScript(short.script).postCopy
      sourceDetails = `Vertical short "${short.title || source.label}"${postCopy ? ` — caption idea: ${postCopy.slice(0, 400)}` : ''}`
    }
  } else if (source.kind === 'recap') {
    const chapters = chaptersRepo.listChaptersBySeries(source.seriesSlug)
    const rendered = chapters.filter((c) => c.videoAssetId).length
    sourceDetails = `Full series recap of ${source.seriesTitle} (${rendered} rendered chapter${rendered === 1 ? '' : 's'})`
  }

  // Prior uploads for the series are the style/tags anchor (newest first, own job excluded).
  const seenTitles = new Set<string>()
  const references: MetadataReference[] = []
  for (const job of pubRepo.listUploadJobs()) {
    if (job.seriesSlug !== source.seriesSlug || job.id === input.jobId) continue
    const title = job.title.trim()
    if (!title || seenTitles.has(title.toLowerCase())) continue
    seenTitles.add(title.toLowerCase())
    references.push({
      title,
      description: job.description,
      tags: parseJson<string[]>(job.tagsJson, []),
    })
    if (references.length >= 6) break
  }

  const prompt = buildMetadataPrompt({
    seriesTitle: series?.title || source.seriesTitle,
    seriesFacts: {
      genre: series?.genre,
      tone: series?.defaultTone,
      hints: series?.userHints,
    },
    sourceKind: source.kind,
    sourceLabel: source.label,
    sourceDetails,
    chapterBlock,
    current: input.current,
    references,
    userMessage: input.userMessage,
  })

  const llm = new LLMService({
    slot: 'general',
    temperature: 0.65,
    topP: 0.9,
    label: 'publish:metadata',
    signal: input.signal,
  })
  const result = await withUsageScope({ seriesSlug: source.seriesSlug, stage: 'publish' }, () =>
    llm.generateParsed(prompt, PublishMetadataSchema),
  )

  let title = ensureSeriesInTitle(result.title || input.current.title, series?.title || source.seriesTitle)
  if (!title) title = input.current.title.slice(0, 100)
  let description = (result.description || input.current.description).replace(/[<>]/g, '').trim()
  // Measured chapter sections are mandatory for ranges and must stay exact — reserve their room before the 5000 cap.
  if (chapterBlock && !description.includes(chapterBlock.split('\n')[0])) {
    const room = Math.max(0, 5000 - chapterBlock.length - 2)
    description = `${description.slice(0, room).trimEnd()}\n\n${chapterBlock}`.trim()
  } else {
    description = description.slice(0, 5000)
  }
  const tags = fitTags(result.tags?.length ? result.tags : input.current.tags)

  return { title, description, tags }
}
