import { z } from 'zod'
import { requireSignedIn } from '~/features/account/session'
import * as panelsRepo from '~/shared/db/repository/panels'
import { withAgentScope } from '~/shared/llm/agentQueue'
import { encodePanelImage } from '~/shared/llm/imageEncoding'
import { panelCropCachedFile } from '~/shared/media/panelImage'
import { toToolError, McpToolError } from '../errors'
import { blocks, caller, defineTool, startTask } from '../tool'
import { refuseIfBusy } from './actions'
import { requireChapter } from './state'

/**
 * Plan 37 T1: getting chapters in and panels right. Thin wrappers over the tRPC procedures the Browse page, the chunk
 * canvas and FramingEditor call.
 */

const slug = z.string().describe('The series slug')
const chapterNumber = z.number().describe('The chapter number within the series')
const box = z.object({ x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() })

async function requireSource(seriesSlug: string) {
  const s = await caller().series.get(seriesSlug)
  if (!s.sourceId || !s.sourceExternalId) throw new McpToolError('NOT_READY', `${seriesSlug} has no linked source`)
  return { sourceId: s.sourceId, externalId: s.sourceExternalId }
}

const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)

export const libraryTools = [
  defineTool({
    name: 'add_series',
    title: 'Add a series from a source',
    description:
      'Creates a series linked to a source title (ids from the Browse page: sourceId like "webtoons", the source\'s own externalId), ' +
      'like Browse → create. slug and title default to the source title. Refused when the slug exists.',
    input: z.object({
      sourceId: z.string(),
      externalId: z.string(),
      slug: z
        .string()
        .regex(/^[a-z0-9-]+$/)
        .optional()
        .describe('Lowercase letters, digits and dashes; default: from the title'),
      title: z.string().optional(),
    }),
    kind: 'write',
    run: async ({ sourceId, externalId, slug, title }) => {
      const details = title && slug ? null : await caller().scrapers.getSeries({ sourceId, externalId })
      const name = title ?? details?.title ?? ''
      const made = slug ?? slugify(name)
      if (!made || !name) throw new McpToolError('BAD_INPUT', 'Could not derive a slug and title: pass both')
      const created = await caller().series.create({ slug: made, title: name, sourceId, sourceExternalId: externalId })
      return { slug: created.slug, title: created.title }
    },
  }),

  defineTool({
    name: 'list_source_chapters',
    title: "List a series' chapters at its source",
    description:
      "Every chapter the series' source lists: number, title, upload date, and whether it is already registered in the app. " +
      'This is how to see new chapters and side-story titles. Pull the ones you want with pull_chapters.',
    input: z.object({ slug }),
    kind: 'read',
    run: async ({ slug }) => {
      const source = await requireSource(slug)
      const have = new Map((await caller().chapters.list(slug)).map((c) => [c.chapterNumber, c.kind]))
      const chapters = await caller().scrapers.getChapters(source)
      return {
        chapters: chapters.map((c) => ({
          number: c.number,
          title: c.title,
          uploaded: c.uploadDateMillis ? new Date(c.uploadDateMillis).toISOString().slice(0, 10) : null,
          registered: have.has(c.number),
          kind: have.get(c.number) ?? null,
        })),
      }
    },
  }),

  defineTool({
    name: 'pull_chapters',
    title: 'Download chapters from the source',
    description:
      "Registers and downloads these chapters' images, ONE AT A TIME in the order given (minutes each). Returns a taskId at " +
      'once; get_task reads the per-chapter outcome ({number, ok, error?}) when it is done. A failed chapter does not stop the rest.',
    input: z.object({ slug, numbers: z.array(z.number().int()).min(1).max(100) }),
    kind: 'write',
    perMinute: 6,
    run: async ({ slug, numbers }) => {
      const source = await requireSource(slug)
      return startTask(`pull:${slug}`, async () => {
        await caller().series.syncChapters(slug)
        const listed = new Map((await caller().scrapers.getChapters(source)).map((c) => [c.number, c]))
        const results: { number: number; ok: boolean; error?: string }[] = []
        for (const number of numbers) {
          try {
            const found = listed.get(number)
            if (!found) throw new McpToolError('NOT_FOUND', `The source lists no chapter ${number}`)
            await caller().chapters.scrapeAndRegister({ seriesSlug: slug, chapterNumber: number, url: found.viewerUrl, title: found.title })
            results.push({ number, ok: true })
          } catch (err) {
            results.push({ number, ok: false, error: toToolError(err).message })
          }
        }
        return { results }
      })
    },
  }),

  defineTool({
    name: 'set_chapter_kind',
    title: 'Mark a chapter main or a side story',
    description:
      'Records a decision that a chapter is "main" or a "filler" (side story, special, notice). A side story is left out of story memory, ' +
      "the order gate, the series job and a range's default chapters. Your word is final: the app's own check never overwrites it.",
    input: z.object({ slug, chapterNumber, kind: z.enum(['main', 'filler']) }),
    kind: 'write',
    run: async ({ slug, chapterNumber, kind }) => {
      const chapter = requireChapter(slug, chapterNumber)
      const updated = await caller().chapters.update({ id: chapter.id, kind })
      return { chapterNumber, kind: updated.kind, kindSource: updated.kindSource }
    },
  }),

  defineTool({
    name: 'run_chunk',
    title: 'Detect the panels of a chapter',
    description:
      'Runs panel detection (chunking) for a chapter that has its raw image: minutes of local work, no model requests. ' +
      'Re-chunking deletes every panel and the boxes corrected by hand. Returns the runId; read the outcome with ' +
      'get_chapter_status. Refused while the chapter has a run. start_chapter_run never re-detects panels, so this is the only way.',
    input: z.object({ slug, chapterNumber }),
    kind: 'write',
    perMinute: 10,
    run: async ({ slug, chapterNumber }, ctx) => {
      refuseIfBusy(requireChapter(slug, chapterNumber).id)
      try {
        requireSignedIn()
      } catch {
        throw new McpToolError('NOT_READY', 'The user must sign in to Narrator in the app first')
      }
      return withAgentScope({ harness: ctx.harness }, () => caller().pipeline.runChunk({ seriesSlug: slug, chapterNumber }))
    },
  }),

  defineTool({
    name: 'get_panel_image',
    title: 'See a panel',
    description:
      'One panel as an image: view "crop" is the panel\'s box, "frame" the video frame inside it (the hand frame, else the auto frame). ' +
      'Look before you edit its box or frame.',
    input: z.object({ panelId: z.number(), view: z.enum(['crop', 'frame']).default('crop') }),
    kind: 'read',
    run: async ({ panelId, view }) => {
      const panel = panelsRepo.getPanel(panelId)
      if (!panel) throw new McpToolError('NOT_FOUND', `No panel ${panelId}`)
      const file = await panelCropCachedFile(panel, { framed: view === 'frame' })
      const encoded = file && (await encodePanelImage(file, 1024))
      const [, mimeType, data] = (encoded && /^data:([^;]+);base64,(.*)$/s.exec(encoded.dataUrl)) || []
      if (!data) throw new McpToolError('NOT_FOUND', 'The panel image could not be read')
      return blocks([
        { type: 'text', text: `--- Panel ${panel.panelIndex} (id ${panel.id}, ${view}) ---` },
        { type: 'image', mimeType, data },
      ])
    },
  }),

  defineTool({
    name: 'set_panel_boxes',
    title: 'Move panel boxes',
    description:
      "Moves panels' boxes in whole chapter-image pixels (the chunk canvas's Save). Clears what depended on the old crop. " +
      'Refused while the chapter runs. Then starts a background castId refresh (as the canvas does) so moved panels get faces, bubbles and an auto frame.',
    input: z.object({ slug, chapterNumber, boxes: z.array(z.object({ panelId: z.number(), box })).min(1) }),
    kind: 'write',
    run: async ({ slug, chapterNumber, boxes }, ctx) => {
      const chapter = requireChapter(slug, chapterNumber)
      refuseIfBusy(chapter.id)
      const saved = await caller().panels.updateBboxes({ chapterId: chapter.id, boxes })
      // The canvas's Save does the same: saved boxes have no faces/frame until castId runs on them.
      const castRefresh = await withAgentScope({ harness: ctx.harness }, () => caller().pipeline.refreshCastId({ chapterId: chapter.id }))
      return { saved, castRefresh }
    },
  }),

  defineTool({
    name: 'set_panel_frame',
    title: 'Set a panel video frame',
    description:
      "The hand video frame inside a panel, in the panel CROP's own pixels (0,0 = its top-left); wins over the auto frame. " +
      'bbox null clears it so the auto frame applies. Refused while the chapter runs.',
    input: z.object({ panelId: z.number(), bbox: box.nullable() }),
    kind: 'write',
    run: ({ panelId, bbox }) => {
      const panel = panelsRepo.getPanel(panelId)
      if (!panel) throw new McpToolError('NOT_FOUND', `No panel ${panelId}`)
      refuseIfBusy(panel.chapterId)
      return caller().panels.setTrimBbox({ panelId, box: bbox })
    },
  }),

  defineTool({
    name: 'auto_frame',
    title: 'Auto-frame a chapter',
    description:
      "The Frames tab's Auto-frame: the frame model over every panel without a hand frame. Hand frames are never touched. Refused while the chapter runs.",
    input: z.object({ slug, chapterNumber }),
    kind: 'write',
    run: ({ slug, chapterNumber }) => {
      const chapter = requireChapter(slug, chapterNumber)
      refuseIfBusy(chapter.id)
      return caller().panels.autoFrame({ chapterId: chapter.id })
    },
  }),
]
