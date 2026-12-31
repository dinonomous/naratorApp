import { z } from 'zod'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import * as seriesRepo from '~/shared/db/repository/series'
import { getApiKey } from '~/shared/settings'
import { withAgentScope } from '~/shared/llm/agentQueue'
import { EMOTIONS } from '~/features/narration/pacing/config'
import { CUSTOM_STYLE_MAX } from '~/features/narration/prompts/personality'
import { rebuildMemory } from '~/features/narration/memory/storyMemory'
import { INTRO_PARTS } from '~/features/video/introScript'
import { requireSignedIn } from '~/features/account/session'
import { findActiveRunForChapter } from '~/pipeline/jobRunner'
import { STAGE_ORDER } from '~/pipeline/types'
import { McpToolError } from '../errors'
import { stopHookFor } from '../stopHook'
import { caller, defineTool, startTask, type ToolContext } from '../tool'
import { nextTask } from './queue'
import { requireChapter } from './state'

/**
 * Tools that change things. Every one calls the procedure the app's own button or editor calls, so an
 * edit from the harness is exactly an edit from the user. Anything with model calls in it runs inside
 * `withAgentScope` (those calls come back to the harness) and returns at once: blocking on it would
 * make the harness wait on itself.
 */

const slug = z.string().describe('The series slug')
const chapterNumber = z.number().describe('The chapter number within the series')
const rangeId = z.number().describe('The range id (from list_ranges)')

const asAgent = <T>(ctx: ToolContext, fn: () => Promise<T>) => withAgentScope({ harness: ctx.harness }, fn)

/** The edits a run would overwrite or read half of are refused while it runs (same rule as the app). */
export function refuseIfBusy(chapterId: number): void {
  const chapter = chaptersRepo.getChapter(chapterId)
  const active = chapter && findActiveRunForChapter(chapter.seriesSlug, chapter.chapterNumber)
  if (active) {
    throw new McpToolError(
      'BUSY',
      `${chapter.seriesSlug} #${chapter.chapterNumber} is running (${active.lastStage ?? 'starting'}); cancel it or wait`,
      {
        runId: active.runId,
        stage: active.lastStage,
      },
    )
  }
}

function groupChapter(groupId: number): number {
  const group = faceGroupsRepo.getGroup(groupId)
  if (!group) throw new McpToolError('NOT_FOUND', `No face group ${groupId}`)
  return group.chapterId
}

const IntroBeat = z.object({
  part: z.enum(INTRO_PARTS),
  panelId: z.number(),
  text: z.string().max(400),
  emotion: z.enum(EMOTIONS),
  intensity: z.number().min(0).max(1),
})

export const actionTools = [
  // --- runs -------------------------------------------------------------------------------------------
  defineTool({
    name: 'start_chapter_run',
    title: 'Run a chapter',
    description:
      "Starts the chapter's pipeline (castId → vision → narration → tts → clean → video) from where it stopped, " +
      'or from fromStage to redo a stage and everything after it. Its model calls come to you: the reply carries ' +
      'the first request, and each accepted submit_response the next, until a reply says done:true. Check ' +
      'get_chapter_status first; refused while the chapter already runs. Never re-detects panels.',
    input: z.object({
      slug,
      chapterNumber,
      fromStage: z.enum(STAGE_ORDER).optional().describe('Redo from this stage; omitted = resume where it stopped'),
    }),
    kind: 'write',
    perMinute: 10,
    run: async ({ slug, chapterNumber, fromStage }, ctx) => {
      requireChapter(slug, chapterNumber)
      // The pipeline's own start gate: a session verified this launch rides out an `offline` blip (plan 37 L1).
      try {
        requireSignedIn()
      } catch {
        throw new McpToolError('NOT_READY', 'The user must sign in to Narrator in the app first')
      }
      const started = await asAgent(ctx, () => caller().pipeline.run({ seriesSlug: slug, chapterNumber, fromStage }))
      return nextTask({ seriesSlug: slug, chapterNumber }, { ...started, stopHook: stopHookFor(ctx.harness) })
    },
  }),

  defineTool({
    name: 'cancel_run',
    title: 'Cancel a run',
    description: "Stops a run, like the app's Stop button. Its waiting requests are cancelled. The chapter keeps what finished.",
    input: z.object({ runId: z.string() }),
    kind: 'write',
    run: ({ runId }) => caller().pipeline.cancel({ runId }),
  }),

  // --- review answers ---------------------------------------------------------------------------------
  defineTool({
    name: 'name_face_group',
    title: 'Name a face group',
    description:
      'Names one face group (see list_face_groups): an existing cast member by castMemberId, or a name (an existing ' +
      'name or alias is matched; a new one adds a cast member). Later chapters then recognise this face. Refused while the chapter runs.',
    input: z.object({
      groupId: z.number(),
      castMemberId: z.number().optional().describe('An existing cast member'),
      name: z.string().trim().min(1).max(80).optional().describe('Or a name'),
    }),
    kind: 'write',
    run: async ({ groupId, castMemberId, name }) => {
      if (castMemberId === undefined && !name) throw new McpToolError('BAD_INPUT', 'Give castMemberId or name')
      refuseIfBusy(groupChapter(groupId))
      const member = await caller().characters.groups.name({ groupId, castMemberId, name })
      return { castMemberId: member.id, name: member.name }
    },
  }),

  defineTool({
    name: 'ignore_face_group',
    title: 'Ignore a face group',
    description: 'Marks a face group as scenery nobody names (a normal answer for background faces). Undo with reopen_face_group.',
    input: z.object({ groupId: z.number() }),
    kind: 'write',
    run: async ({ groupId }) => {
      refuseIfBusy(groupChapter(groupId))
      return { ok: await caller().characters.groups.ignore(groupId) }
    },
  }),

  defineTool({
    name: 'reopen_face_group',
    title: 'Reopen a face group',
    description: 'Puts an ignored face group back to unresolved.',
    input: z.object({ groupId: z.number() }),
    kind: 'write',
    run: async ({ groupId }) => {
      refuseIfBusy(groupChapter(groupId))
      return { ok: await caller().characters.groups.reopen(groupId) }
    },
  }),

  // --- edits ------------------------------------------------------------------------------------------
  defineTool({
    name: 'update_series',
    title: 'Update series settings',
    description:
      "Changes a series' settings. Narrator mode, person, genre, tone and hints are read when the narration stage " +
      'starts; removeText at each stage boundary; thumbnailPrompt by the next thumbnail.',
    input: z.object({
      slug,
      title: z.string().optional(),
      genre: z.string().optional(),
      defaultTone: z.string().optional(),
      userHints: z.string().optional().describe('Free-text guidance the narrator reads'),
      narratorMode: z
        .string()
        .optional()
        .describe('Narrator personality: ghost, herald, witness, descent, riot, or custom (uses narratorStyle)'),
      narratorStyle: z
        .string()
        .max(CUSTOM_STYLE_MAX)
        .optional()
        .describe("The creator's own narrator voice, used when narratorMode is custom"),
      narratorHouseStyle: z.boolean().optional().describe('custom only: keep the shared house style under it (default true)'),
      narrationPerson: z.string().optional(),
      removeText: z.enum(['off', 'empty']).optional().describe('"empty" removes speech text from the video'),
      thumbnailPrompt: z.string().max(1000).optional(),
    }),
    kind: 'write',
    run: async ({ slug, thumbnailPrompt, ...fields }) => {
      await caller().series.update({ slug, ...fields })
      // series.update doesn't take the thumbnail direction; thumbnail.generate saves it the same way.
      if (thumbnailPrompt !== undefined) seriesRepo.updateSeries(slug, { thumbnailPrompt: thumbnailPrompt.trim() })
      return { ok: true }
    },
  }),

  defineTool({
    name: 'edit_story_memory',
    title: 'Edit story memory',
    description:
      "Edits what the narrator remembers about the series (see get_series story): a chapter's one line, the open " +
      "threads the next chapter starts from, or a character's note. Read by every narration batch from the next one on.",
    input: z.object({
      slug,
      lines: z
        .array(z.object({ chapterNumber, line: z.string().min(1) }))
        .optional()
        .describe("Replaces these chapters' one-line memories"),
      threads: z.array(z.string()).optional().describe('Replaces the open-thread list (at most 8)'),
      notes: z
        .array(z.object({ name: z.string(), note: z.string().min(1) }))
        .optional()
        .describe("Replaces these characters' notes (cast member name or alias)"),
    }),
    kind: 'write',
    run: async ({ slug, lines, threads, notes }) => {
      const memory = caller().narration.memory
      // Validate every part before the first write, so a bad note cannot leave earlier lines saved.
      const lineWrites = (lines ?? []).map(({ chapterNumber, line }) => {
        requireChapter(slug, chapterNumber)
        const text = line.trim()
        if (!text) throw new McpToolError('BAD_INPUT', 'A chapter line cannot be empty')
        return { chapterNumber, line: text }
      })
      const threadWrites = threads?.map((t) => t.trim()).filter(Boolean)
      if (threadWrites && threadWrites.length > 8) throw new McpToolError('BAD_INPUT', 'At most 8 open threads')
      const noteWrites = (notes ?? []).map(({ name, note }) => {
        const member = castRepo.findByNameOrAlias(slug, name)
        if (!member) throw new Error(`No cast member named "${name}" in ${slug}`)
        const text = note.trim()
        if (!text) throw new McpToolError('BAD_INPUT', 'A character note cannot be empty')
        return { castMemberId: member.id, note: text }
      })
      const current = await memory.get({ seriesSlug: slug })
      if ((threadWrites || noteWrites.length) && current.lines.length === 0)
        throw new McpToolError('NOT_READY', 'Nothing to edit yet: narrate a chapter first')
      for (const { chapterNumber, line } of lineWrites) await memory.setLine({ seriesSlug: slug, chapterNumber, line })
      if (threadWrites) await memory.setThreads({ seriesSlug: slug, threads: threadWrites })
      for (const { castMemberId, note } of noteWrites) await memory.setNote({ seriesSlug: slug, castMemberId, note })
      return memory.get({ seriesSlug: slug })
    },
  }),

  defineTool({
    name: 'set_voice_profile',
    title: 'Set the voice',
    description:
      "Sets the series' narrator voice profile (same shape get_series returns), or null to follow the app default. " +
      'Read at voicing time; audio voiced with older settings is re-voiced by the next video render.',
    input: z.object({ slug, profile: z.record(z.string(), z.unknown()).nullable() }),
    kind: 'write',
    run: async ({ slug, profile }) => {
      await caller().tts.setSeriesProfile({ seriesSlug: slug, profile: profile as never })
      return { ok: true }
    },
  }),

  defineTool({
    name: 'edit_panel_narration',
    title: "Edit one panel's narration",
    description:
      "Replaces one panel's narration text, re-voices that panel and marks the video for re-render (start_chapter_run " +
      'with fromStage "video" renders it). Refused while the chapter runs.',
    input: z.object({ slug, chapterNumber, panelIndex: z.number().int().min(0), text: z.string().min(1).max(2000) }),
    kind: 'write',
    run: async ({ slug, chapterNumber, panelIndex, text }) => {
      await caller().narration.refreshPanel({ seriesSlug: slug, chapterNumber, panelIndex, narration: text })
      return { ok: true }
    },
  }),

  defineTool({
    name: 'set_panel_text_only',
    title: 'Mark a panel text-only',
    description:
      'Marks one panel as only lettering (a caption card, a lone bubble): it gets no clip, and its narration is cleared ' +
      '(the old line stays in history; move it onto a neighbouring panel with edit_panel_narration if it carries the story). ' +
      'textOnly false takes the mark back; the panel stays silent until its narration is edited. Marks the video for ' +
      're-render. Refused while the chapter runs.',
    input: z.object({ slug, chapterNumber, panelIndex: z.number().int().min(0), textOnly: z.boolean() }),
    kind: 'write',
    run: async ({ slug, chapterNumber, panelIndex, textOnly }) =>
      caller().narration.setTextOnly({ seriesSlug: slug, chapterNumber, panelIndex, textOnly }),
  }),

  defineTool({
    name: 'update_cast_member',
    title: 'Update a cast member',
    description: 'Renames a character or changes their aliases (replaces the list) or description. Read by every narration batch.',
    input: z.object({
      id: z.number(),
      name: z.string().trim().min(1).optional(),
      aliases: z.array(z.string()).optional(),
      description: z.string().optional(),
    }),
    kind: 'write',
    run: async (input) => {
      const member = await caller().characters.update(input)
      return { id: member.id, name: member.name, aliases: member.aliases, description: member.description }
    },
  }),

  defineTool({
    name: 'merge_cast_members',
    title: 'Merge two cast members',
    description:
      "Folds loserId into winnerId (the loser's name becomes an alias, its faces move over). Cannot be undone: needs confirm: true, and ask the user first.",
    input: z.object({ slug, winnerId: z.number(), loserId: z.number(), confirm: z.literal(true) }),
    kind: 'destructive',
    run: async ({ slug, winnerId, loserId }) => caller().characters.merge({ seriesSlug: slug, winnerId, loserId }),
  }),

  // --- ranges -----------------------------------------------------------------------------------------
  defineTool({
    name: 'create_range',
    title: 'Create a range',
    description: 'Groups chapters into one video (a range). Every chapter needs its own video first.',
    input: z.object({ slug, chapterNumbers: z.array(z.number()).min(1), label: z.string().optional() }),
    kind: 'write',
    run: async ({ slug, chapterNumbers, label }) => {
      const chapterIds = chapterNumbers.map((n) => requireChapter(slug, n).id)
      const range = await caller().chapterRanges.create({ seriesSlug: slug, chapterIds, label })
      return { id: range.id, label: range.label }
    },
  }),

  defineTool({
    name: 'update_range',
    title: 'Update a range',
    description:
      "Changes a range's label, outro text, or intro (on/off, style, ask, or its beats: each line on a panelId from " +
      'list_ranges). Bad intro lines are refused with the reason. Takes effect at the next render_range.',
    input: z.object({
      rangeId,
      label: z.string().optional(),
      outroText: z.string().optional(),
      introEnabled: z.boolean().optional(),
      introStyle: z.enum(['hook', 'hook_recap']).optional(),
      introAsk: z.enum(['none', 'subscribe', 'comment']).optional(),
      introBeats: z.array(IntroBeat).optional(),
    }),
    kind: 'write',
    run: async ({ rangeId, ...values }) => {
      await caller().chapterRanges.update({ id: rangeId, ...values })
      return { ok: true }
    },
  }),

  defineTool({
    name: 'rebuild_story_memory',
    title: 'Rebuild story memory',
    description:
      "Rebuilds a series' story memory (each chapter's one line, the open threads, every character's note) from the " +
      'narration it already has, oldest chapter first: one request per chapter, chained, each answered from the ' +
      "previous chapter's threads and notes. For a series narrated before memory was kept per chapter. get_task has the result.",
    input: z.object({ slug }),
    kind: 'write',
    run: ({ slug }, ctx) =>
      nextTask(
        undefined,
        startTask(`memory:${slug}`, () => asAgent(ctx, () => rebuildMemory(slug))),
      ),
  }),

  defineTool({
    name: 'generate_outro',
    title: 'Write the outro',
    description: "Writes the range's end-credits line. The reply carries its model request (a taskId alongside); get_task has the text.",
    input: z.object({ rangeId, direction: z.string().max(500).optional().describe('What the line should do; saved on the range') }),
    kind: 'write',
    run: ({ rangeId, direction }, ctx) =>
      nextTask(
        undefined,
        startTask(`outro:${rangeId}`, () =>
          asAgent(ctx, async () => ({ outroText: (await caller().chapterRanges.generateOutro({ id: rangeId, direction })).outroText })),
        ),
      ),
  }),

  defineTool({
    name: 'generate_intro',
    title: 'Write the intro',
    description:
      "Writes the range's cold-open intro script (scene pick → write → check → revise; each a request that comes " +
      'to you, chained: each answer returns the next). get_task has the beats. Edit them with update_range.',
    input: z.object({
      rangeId,
      style: z.enum(['hook', 'hook_recap']).optional(),
      ask: z.enum(['none', 'subscribe', 'comment']).optional(),
      direction: z.string().max(1000).optional().describe("The creator's direction; saved on the range"),
    }),
    kind: 'write',
    perMinute: 6,
    run: ({ rangeId, style, ask, direction }, ctx) =>
      nextTask(
        undefined,
        startTask(`intro:${rangeId}`, () =>
          asAgent(ctx, async () => {
            const range = await caller().chapterRanges.generateIntro({ id: rangeId, style, ask, direction })
            return { introBeats: range.introBeats.map(({ panelUrl: _, ...beat }) => beat) }
          }),
        ),
      ),
  }),

  defineTool({
    name: 'generate_thumbnail',
    title: 'Make a thumbnail',
    description:
      'Makes a thumbnail for a range (rangeId) or the series cover (slug). Picking the hook, writing the image ' +
      "prompt and reviewing the picture come to you; the picture itself is drawn by the app's OpenRouter image " +
      'model and is billed there. The reply carries the first request (a taskId alongside).',
    input: z.object({
      rangeId: z.number().optional().describe('A range; or give slug for the series cover'),
      slug: z.string().optional(),
      label: z.string().optional().describe('Headline drawn into the image'),
      userPrompt: z.string().max(1000).optional().describe("The creator's direction; saved"),
    }),
    kind: 'write',
    perMinute: 3,
    run: ({ rangeId, slug, label, userPrompt }, ctx) => {
      if ((rangeId === undefined) === (slug === undefined)) throw new McpToolError('BAD_INPUT', 'Give exactly one of rangeId or slug')
      getApiKey('openrouter') // the image model has no harness path: fail now, not after three answered requests
      if (rangeId !== undefined) {
        return nextTask(
          undefined,
          startTask(`thumbnail:range:${rangeId}`, () =>
            asAgent(ctx, async () => {
              await caller().chapterRanges.generateThumbnail({ id: rangeId, label, userPrompt })
              return { ok: true }
            }),
          ),
        )
      }
      return nextTask(
        undefined,
        startTask(`thumbnail:series:${slug}`, () =>
          asAgent(ctx, async () => {
            const { hook, prompt } = await caller().thumbnail.generate({ seriesSlug: slug!, titleText: label, userPrompt })
            return { hook, prompt }
          }),
        ),
      )
    },
  }),

  defineTool({
    name: 'render_range',
    title: 'Render a range video',
    description: "Joins the range's chapter videos with its intro and outro into one video (ffmpeg, no model). Returns a taskId.",
    input: z.object({ rangeId }),
    kind: 'write',
    perMinute: 3,
    run: ({ rangeId }) =>
      startTask(`render:${rangeId}`, async () => {
        const range = await caller().chapterRanges.render(rangeId)
        return { status: range.status }
      }),
  }),
]
