import { app } from 'electron'
import { z } from 'zod'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as chapterTagsRepo from '~/shared/db/repository/chapterTags'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import { agentQueue } from '~/shared/llm/agentQueue'
import { encodePanelImage } from '~/shared/llm/imageEncoding'
import { panelCropCachedFile } from '~/shared/media/panelImage'
import { MARK_CLOSE, MARK_OPEN } from '~/features/narration/tags'
import { findActiveRunForChapter, listActiveRuns } from '~/pipeline/jobRunner'
import { OPTIONAL_STAGES, STAGE_ORDER, type ChapterStage } from '~/pipeline/types'
import type { McpBlock } from '../content'
import { McpToolError } from '../errors'
import { stopHookFor } from '../stopHook'
import { blocks, caller, defineTool, getTask } from '../tool'

/** Read-only views of the app's state, compact on purpose: no media URLs, paths or keys. */

const MAX_IMAGES = 12

const slug = z.string().describe('The series slug (from list_series)')
const chapterNumber = z.number().describe('The chapter number within the series')

export function requireChapter(seriesSlug: string, number: number) {
  const chapter = chaptersRepo.getChapterByNumber(seriesSlug, number)
  if (!chapter) throw new McpToolError('NOT_FOUND', `No chapter ${number} in ${seriesSlug}`)
  return chapter
}

/** The first stage a plain run would start at; null when every stage is done. */
function nextStage(stages: { stage: ChapterStage; status: string }[]): string | null {
  const byStage = new Map(stages.map((s) => [s.stage, s.status]))
  return STAGE_ORDER.find((stage) => byStage.has(stage) && byStage.get(stage) !== 'done') ?? null
}

/** Panel crops as image blocks, each after its label, like a vision request. */
async function panelImages(panels: { id: number; panelIndex: number }[]): Promise<McpBlock[]> {
  const out: McpBlock[] = []
  for (const { id, panelIndex } of panels.slice(0, MAX_IMAGES)) {
    const panel = panelsRepo.getPanel(id)
    const file = panel && (await panelCropCachedFile(panel))
    const encoded = file && (await encodePanelImage(file, 768))
    if (!encoded) continue
    const [, mimeType, data] = /^data:([^;]+);base64,(.*)$/s.exec(encoded.dataUrl) ?? []
    out.push({ type: 'text', text: `--- Panel ${panelIndex} ---` }, { type: 'image', mimeType, data })
  }
  return out
}

/**
 * Model requests the app is blocked on, oldest first. A run whose request nobody answers just waits (plan 30), so
 * the status tools say so instead of a run that only looks busy.
 */
function waitingOnYou(chapter?: { slug: string; chapterNumber: number }) {
  const waiting = agentQueue
    .list()
    .filter((r) => !chapter || (r.scope.seriesSlug === chapter.slug && r.scope.chapterNumber === chapter.chapterNumber))
    .map(({ label, scope, waitingSeconds }) => ({ label, chapter: scope.chapterNumber, waitingSeconds }))
  return waiting.length
    ? { waitingOnYou: waiting, next: 'The run is waiting for your answer: call next_request and answer what it hands you.' }
    : { waitingOnYou: [] }
}

export const stateTools = [
  defineTool({
    name: 'get_app_status',
    title: 'App status',
    description:
      'Whether the app is ready to run (signed in, local models downloaded), what is running now, and how many model requests wait on you. Call this first.',
    input: z.object({}),
    kind: 'read',
    run: async (_, ctx) => {
      const account = await caller().account.status()
      const models = await caller().models.status()
      const activeRuns = listActiveRuns()
      return {
        stopHook: stopHookFor(ctx.harness),
        appVersion: app.getVersion(),
        account: account.state,
        localModels: models.state,
        activeRuns,
        ...waitingOnYou(),
        busy: activeRuns.length > 0,
      }
    },
  }),

  defineTool({
    name: 'get_settings',
    title: 'Model settings',
    description:
      "The models the app's own buttons use per slot, and which provider keys are set (never the keys). Runs you start use your model instead, except the thumbnail image model.",
    input: z.object({}),
    kind: 'read',
    run: async () => {
      const { models, keys } = await caller().settings.get()
      return { models, keysSet: Object.fromEntries(Object.entries(keys).map(([provider, k]) => [provider, k.set])) }
    },
  }),

  defineTool({
    name: 'list_series',
    title: 'List series',
    description: 'Every series in the library with its chapter counts.',
    input: z.object({}),
    kind: 'read',
    run: async () => ({
      series: (await caller().series.list()).map((s) => ({
        slug: s.slug,
        title: s.title,
        genre: s.genre,
        narratorMode: s.narratorMode,
        narrationPerson: s.narrationPerson,
        removeText: s.removeText,
        chapters: s.chapterCount,
        withVideo: s.renderedCount,
      })),
    }),
  }),

  defineTool({
    name: 'get_series',
    title: 'Get a series',
    description:
      "One series' settings, its story memory (one line per chapter, the open threads, each character's note: what " +
      'the narrator remembers going into the next chapter) and voice profile.',
    input: z.object({ slug }),
    kind: 'read',
    run: async ({ slug }) => {
      const s = await caller().series.get(slug)
      const story = await caller().narration.memory.get({ seriesSlug: slug })
      const voice = await caller().tts.profile({ seriesSlug: slug })
      return {
        slug: s.slug,
        title: s.title,
        genre: s.genre,
        defaultTone: s.defaultTone,
        userHints: s.userHints,
        narratorMode: s.narratorMode,
        narrationPerson: s.narrationPerson,
        narratorStyle: s.narratorStyle,
        narratorHouseStyle: s.narratorHouseStyle,
        removeText: s.removeText,
        thumbnailPrompt: s.thumbnailPrompt,
        story,
        voiceProfile: voice.series ?? { followsAppDefault: true, ...voice.app },
      }
    },
  }),

  defineTool({
    name: 'list_chapters',
    title: 'List chapters',
    description:
      "A series' chapters with each stage's status, the stage a run would start at, open name questions, and whether a run is active.",
    input: z.object({ slug }),
    kind: 'read',
    run: async ({ slug }) => {
      const stages = await caller().pipeline.stagesForSeries(slug)
      return {
        chapters: chaptersRepo.listChaptersBySeries(slug).map((c) => {
          const s = stages[c.id] ?? {}
          // Absent = pending, except an optional stage, which is listed only while the series has it on.
          const inPlay = (stage: ChapterStage) => !OPTIONAL_STAGES.has(stage) || stage in s
          return {
            chapterNumber: c.chapterNumber,
            panels: c.panelCount,
            stages: s,
            nextStage: STAGE_ORDER.find((stage) => inPlay(stage) && s[stage] !== 'done') ?? null,
            openQuestions: chapterTagsRepo.countQuestions(c.id),
            hasVideo: Boolean(c.videoAssetId),
            running: Boolean(findActiveRunForChapter(slug, c.chapterNumber)),
          }
        }),
      }
    },
  }),

  defineTool({
    name: 'get_chapter_status',
    title: 'Chapter status',
    description:
      "One chapter's stages (status, times, error), the stage a run would start at, what it is paused for " +
      '(name-questions: answer_tags), and its active run. reviewStop "castId" means the last run stopped for a ' +
      'face review; when the user asks for the run, start it (that is the sign-off). Check before start_chapter_run.',
    input: z.object({ slug, chapterNumber }),
    kind: 'read',
    run: async ({ slug, chapterNumber }) => {
      const chapter = requireChapter(slug, chapterNumber)
      const stages = await caller().pipeline.status({ seriesSlug: slug, chapterNumber })
      const activeRun = findActiveRunForChapter(slug, chapterNumber) ?? null
      const next = nextStage(stages)
      const questions = chapterTagsRepo.countQuestions(chapter.id)
      const castIdDone = stages.find((s) => s.stage === 'castId')?.status === 'done'
      // Only open name questions block a run. The castId stop has no "reviewed" flag to clear: like the
      // app's own Run button, starting the next run IS the sign-off, so it is reported, never a pause.
      const pausedFor = activeRun ? null : questions > 0 ? 'name-questions' : null
      const reviewStop = !activeRun && castIdDone && next === 'vision' ? 'castId' : null
      return {
        stages,
        nextStage: next,
        pausedFor,
        reviewStop,
        openQuestions: questions,
        activeRun,
        ...waitingOnYou({ slug, chapterNumber }),
      }
    },
  }),

  defineTool({
    name: 'get_chapter_content',
    title: 'Chapter content',
    description:
      'What the pipeline wrote for a span of panels: faces, the vision reading, the narration. With images, ' +
      `also each panel's picture (at most ${MAX_IMAGES} per call: page with fromPanel/toPanel).`,
    input: z.object({
      slug,
      chapterNumber,
      fromPanel: z.number().int().min(0).optional().describe('First panel index (inclusive)'),
      toPanel: z.number().int().min(0).optional().describe('Last panel index (inclusive)'),
      include: z
        .array(z.enum(['vision', 'narration', 'faces']))
        .default(['vision', 'narration', 'faces'])
        .describe('Which parts to return'),
      images: z.boolean().default(false).describe(`Also return panel images (max ${MAX_IMAGES})`),
    }),
    kind: 'read',
    run: async ({ slug, chapterNumber, fromPanel, toPanel, include, images }) => {
      const chapter = requireChapter(slug, chapterNumber)
      const panels = panelsRepo
        .listPanelsByChapter(chapter.id)
        .filter((p) => (fromPanel === undefined || p.panelIndex >= fromPanel) && (toPanel === undefined || p.panelIndex <= toPanel))
      const vision = new Map(visionResultsRepo.listLatestVisionResultsByChapter(chapter.id).map((v) => [v.panelIndex, v]))
      const narration = new Map(
        narrationResultsRepo.listLatestNarrationResultsByChapter(chapter.id, DEFAULT_LANGUAGE).map((n) => [n.panelIndex, n]),
      )
      const faces = include.includes('faces') ? panelFacesRepo.listByPanelIds(panels.map((p) => p.id)) : new Map()
      const rows = panels.map((p) => {
        const v = vision.get(p.panelIndex)
        const n = narration.get(p.panelIndex)
        return {
          id: p.id,
          panelIndex: p.panelIndex,
          textOnly: p.textOnly,
          ...(include.includes('faces') && { faces: (faces.get(p.id) ?? []).map((f: { name: string | null }) => f.name ?? 'unnamed') }),
          ...(include.includes('vision') &&
            v && {
              vision: {
                scene: v.scene,
                dialogue: v.characterDialogue,
                continuity: v.continuity,
                environment: v.environment,
                meaningful: v.isMeaningful,
                failed: v.extractionFailed,
              },
            }),
          ...(include.includes('narration') && n && { narration: { text: n.text, emotion: n.emotion, intensity: n.intensity } }),
        }
      })
      if (!images) return { panels: rows }
      return blocks([{ type: 'text', text: JSON.stringify({ panels: rows }) }, ...(await panelImages(panels))])
    },
  }),

  defineTool({
    name: 'list_chapter_tags',
    title: 'Name tags and questions',
    description:
      'A chapter\'s name tags: who each #N / nN tag is, open questions (status "question") with candidates and evidence, and the lines each appears in (the tag in **bold**). Answer with answer_tags.',
    input: z.object({ slug, chapterNumber }),
    kind: 'read',
    run: async ({ slug, chapterNumber }) => {
      const chapter = requireChapter(slug, chapterNumber)
      const bold = (line: string) => line.split(MARK_OPEN).join('**').split(MARK_CLOSE).join('**')
      return {
        tags: (await caller().chapterTags.list(chapter.id)).map(({ appearances, hasFace, resolvedBy, ...tag }) => ({
          ...tag,
          hasFace,
          resolvedBy,
          appearances: appearances.map((a) => ({ panelIndex: a.panelIndex, line: bold(a.line) })),
        })),
      }
    },
  }),

  defineTool({
    name: 'list_cast',
    title: 'List cast',
    description: "A series' known characters: id, name, aliases, description, reference faces.",
    input: z.object({ slug }),
    kind: 'read',
    run: async ({ slug }) => ({
      cast: (await caller().characters.list(slug)).map((c) => ({
        id: c.id,
        name: c.name,
        aliases: c.aliases,
        description: c.description,
        referenceFaces: c.refCount,
      })),
    }),
  }),

  defineTool({
    name: 'list_face_groups',
    title: 'Face groups',
    description:
      "A chapter's face groups from castId: each group is one person seen across panels, unresolved until named " +
      'or ignored. With images, one panel per group (solo panels first) so you can see who it is.',
    input: z.object({ slug, chapterNumber, images: z.boolean().default(false).describe(`One panel image per group (max ${MAX_IMAGES})`) }),
    kind: 'read',
    run: async ({ slug, chapterNumber, images }) => {
      const chapter = requireChapter(slug, chapterNumber)
      const groups = (await caller().characters.groups.list(chapter.id)).map((g) => ({
        id: g.id,
        status: g.status,
        name: g.castMemberName,
        castMemberId: g.castMemberId,
        faces: g.faceCount,
        seenWith: g.coPresent,
        appearances: g.appearances.map((a) => ({ panelIndex: a.panelIndex, solo: a.solo, narration: a.narration, scene: a.scene })),
        panelId: (g.appearances.find((a) => a.solo) ?? g.appearances[0])?.panelId,
        panelIndex: (g.appearances.find((a) => a.solo) ?? g.appearances[0])?.panelIndex,
      }))
      const out = { groups: groups.map(({ panelId: _, ...g }) => g) }
      if (!images) return out
      const shown = groups.filter((g) => g.panelId !== undefined).map((g) => ({ id: g.panelId!, panelIndex: g.panelIndex! }))
      return blocks([{ type: 'text', text: JSON.stringify(out) }, ...(await panelImages(shown))])
    },
  }),

  defineTool({
    name: 'list_ranges',
    title: 'List ranges',
    description:
      "A series' chapter ranges (multi-chapter videos): chapters, status, intro script beats, outro text, and whether a thumbnail and video exist.",
    input: z.object({ slug }),
    kind: 'read',
    run: async ({ slug }) => ({
      ranges: (await caller().chapterRanges.list(slug)).map((r) => ({
        id: r.id,
        label: r.label,
        chapterNumbers: r.chapterNumbers,
        status: r.status,
        introEnabled: r.introEnabled,
        introStyle: r.introStyle,
        introAsk: r.introAsk,
        introBeats: r.introBeats.map(({ panelUrl: _, ...beat }) => beat),
        outroText: r.outroText,
        hasThumbnail: Boolean(r.thumbnailAssetId),
        hasVideo: Boolean(r.videoAssetId),
      })),
    }),
  }),

  defineTool({
    name: 'list_recent_jobs',
    title: 'Recent jobs',
    description: 'The latest stage runs across the app (or one series), newest first, with errors. For "what failed and why".',
    input: z.object({
      limit: z.number().int().min(1).max(100).default(30).describe('How many'),
      slug: z.string().optional().describe('Only this series'),
    }),
    kind: 'read',
    run: async ({ limit, slug }) => ({
      jobs: (await caller().jobs.listRecent({ limit: slug ? 500 : limit }))
        .filter((j) => !slug || j.seriesSlug === slug)
        .slice(0, limit)
        .map((j) => ({
          stage: j.type,
          series: j.seriesSlug,
          chapterNumber: j.chapterNumber,
          status: j.status,
          error: j.error,
          startedAt: j.startedAt,
          finishedAt: j.finishedAt,
        })),
    }),
  }),

  defineTool({
    name: 'get_usage',
    title: 'Model usage',
    description: 'Model calls and billed cost per provider and model. Calls you answered show as provider "agent" at no cost.',
    input: z.object({ days: z.number().int().positive().optional().describe('Last N days; all time when omitted') }),
    kind: 'read',
    run: async ({ days }) => caller().usage.summary({ days }),
  }),

  defineTool({
    name: 'get_task',
    title: 'Background task',
    description:
      'The outcome of a task a generate_* or render_range call started: running, done (with its result) or failed (with the error).',
    input: z.object({ taskId: z.string() }),
    kind: 'read',
    run: ({ taskId }) => getTask(taskId),
  }),
]
