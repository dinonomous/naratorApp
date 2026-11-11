import { z } from 'zod'
import * as musicAnalysisRepo from '~/shared/db/repository/musicAnalysis'
import * as seriesRepo from '~/shared/db/repository/series'
import { openBrief } from '~/features/shorts/briefData'
import { storedBeats } from '~/features/music/beats'
import { knobs, KNOBS, ShortScriptSchema, SHORT_RULES } from '~/features/shorts/edit'
import { SHORTS } from '~/features/shorts/shorts.config'
import { McpToolError } from '../errors'
import { blocks, caller, defineTool, isTaskRunning, startTask } from '../tool'

/**
 * Shorts (plan 32 S8): the harness is the writer, so none of these call a model. They wrap the same `shorts.*`
 * procedures the Shorts tab calls; the brief is the one the app's own writer reads (features/shorts/briefData.ts).
 */

const slug = z.string().describe('The series slug (from list_series)')
const shortId = z.number().describe('The short id (from list_shorts or create_short)')
const renderKey = (id: number) => `short:${id}`

/** A refused script comes back with its problem list, so the harness can fix every one and resubmit. */
function refusedScript(err: unknown): never {
  const message = (err as { code?: string; message?: string })?.code === 'BAD_REQUEST' ? (err as Error).message : ''
  if (message.startsWith('The script was not saved')) throw new McpToolError('REJECTED_OUTPUT', message)
  throw err
}

export const shortTools = [
  defineTool({
    name: 'get_short_brief',
    title: 'Brief for writing a short',
    description:
      'The text you write a short from, plus the rules and the script JSON shape. Without chapters: the rules, the series part ' +
      '(every narrated chapter in one line, open story threads, cast) and the narrated chapter numbers: pick up to ' +
      `${SHORTS.writer.maxChapters} chapters that carry one mini-arc. With chapters: also the chapters part, one line per usable panel ` +
      '(id | video-frame w/h | faces | scene | narration), the only panel ids you may use; they are the same ids get_chapter_content returns as `id` (it takes slug and chapterNumber). Plain text. Panel images are not included; ' +
      'call get_chapter_content for a chapter if you need to see them. For music, list_music gives the tracks and their drops. Then create_short and update_short.',
    input: z.object({
      series: slug,
      chapters: z.array(z.number()).min(1).max(SHORTS.writer.maxChapters).optional().describe('Chapter numbers to include panels for'),
      direction: z.string().max(SHORTS.writer.maxDirection).optional().describe("The creator's steer, shown in the series part"),
    }),
    kind: 'read',
    run: ({ series, chapters, direction }) => {
      if (!seriesRepo.getSeries(series)) throw new McpToolError('NOT_FOUND', `No series ${series}`)
      const brief = openBrief(series)
      if (brief.narrated.length === 0) throw new McpToolError('NOT_READY', `${series} has no narrated chapters yet`)
      const missing = (chapters ?? []).filter((n) => !brief.narrated.includes(n))
      if (missing.length > 0)
        throw new McpToolError('BAD_INPUT', `Chapter(s) ${missing.join(', ')} are not narrated`, { narrated: brief.narrated })
      const text = chapters
        ? `${brief.chaptersPart(chapters)}\n\n(Rules and story: call get_short_brief without chapters.)`
        : [SHORT_RULES, `NARRATED CHAPTERS: ${brief.narrated.join(', ')}`, brief.seriesPart(direction ?? '')].join('\n\n')
      return blocks([{ type: 'text', text }])
    },
  }),

  defineTool({
    name: 'list_music',
    title: 'List music tracks',
    description:
      "The user's tagged music library, one row per track: id (use as musicAssetId), name, durationSeconds, loudnessLufs, bpm, and drops " +
      '[{at, riseDb}] (seconds into the track, strongest first; pass one `at` as dropSeconds in update_short, or omit it to use the strongest). ' +
      'Tracks not yet analysed have bpm null and no drops.',
    input: z.object({}),
    kind: 'read',
    run: async () => {
      const tracks = await caller().music.library()
      const analysis = musicAnalysisRepo.listMusicAnalysis(tracks.map((t) => t.assetId))
      const seen = new Set<string>()
      return {
        tracks: tracks.flatMap((t) => {
          if (seen.has(t.assetId)) return []
          seen.add(t.assetId)
          const found = analysis.get(t.assetId)
          const { bpm, drops } = found ? storedBeats(found) : { bpm: null, drops: [] }
          return [
            { id: t.assetId, name: t.name, durationSeconds: found?.durationSeconds ?? null, loudnessLufs: t.loudnessLufs, bpm, drops },
          ]
        }),
      }
    },
  }),

  defineTool({
    name: 'list_shorts',
    title: 'List shorts',
    description:
      "A series' shorts, newest first: id, title, status (draft | rendering | rendered | failed), words, sentences, chapters, error, " +
      'and file urls once rendered. get_short has the script.',
    input: z.object({ series: slug }),
    kind: 'read',
    run: async ({ series }) => ({ shorts: await caller().shorts.list({ slug: series }) }),
  }),

  defineTool({
    name: 'create_short',
    title: 'Create a short',
    description:
      'Makes an empty draft short for a series and returns it (with its id). Nothing is written or rendered. Next: get_short_brief, ' +
      'then update_short with your script. musicAssetId is optional (a track id from list_music); without one the short renders voice only.',
    input: z.object({
      series: slug,
      title: z.string().max(120).optional().describe('A working title; never the series name'),
      direction: z.string().max(SHORTS.writer.maxDirection).optional(),
      musicAssetId: z.string().optional(),
    }),
    kind: 'write',
    run: ({ series, title, direction, musicAssetId }) => caller().shorts.create({ slug: series, title, direction, musicAssetId }),
  }),

  defineTool({
    name: 'update_short',
    title: 'Save a short',
    description:
      "Saves the script and/or settings of a short. The script is VALIDATED against the rules and today's panels: if anything is " +
      'wrong NOTHING is saved and the reply is REJECTED_OUTPUT listing every problem; fix them all and send the whole script again. ' +
      `Settings: title, direction, musicAssetId, dropSeconds (the track's drop, in seconds), musicLevelDb (${KNOBS.musicLevelDb.min} to ${KNOBS.musicLevelDb.max}), ` +
      `voiceSpeed (${KNOBS.voiceSpeed.min} to ${KNOBS.voiceSpeed.max}). Returns the saved summary. Refused while the short is rendering.`,
    input: z.object({
      id: shortId,
      title: z.string().max(120).optional(),
      direction: z.string().max(SHORTS.writer.maxDirection).optional(),
      script: ShortScriptSchema.optional(),
      musicAssetId: z.string().nullable().optional(),
      dropSeconds: z.number().min(0).nullable().optional(),
      musicLevelDb: knobs.musicLevelDb.optional(),
      voiceSpeed: knobs.voiceSpeed.optional(),
    }),
    kind: 'write',
    run: async (args) => {
      try {
        return await caller().shorts.update(args)
      } catch (err) {
        return refusedScript(err)
      }
    },
  }),

  defineTool({
    name: 'render_short',
    title: 'Render a short',
    description:
      'Starts rendering the short (voice, music, captions, video) in the app and returns at once with {status:"rendering", taskId}. ' +
      'Poll get_short until status is rendered or failed (about a minute; failed carries error). Makes both files: with music and ' +
      'voice only. An unchanged short already rendered finishes at once. Costs nothing but local compute. Refused (BUSY) while it renders; ' +
      'a script with problems fails with them in error.',
    input: z.object({ id: shortId }),
    kind: 'write',
    perMinute: 6,
    run: async ({ id }) => {
      const short = await caller().shorts.get({ id })
      if (short.status === 'rendering') throw new McpToolError('BUSY', `Short ${id} is already rendering`)
      const { taskId } = startTask(renderKey(id), () => caller().shorts.render({ id }))
      return { id, status: 'rendering', taskId }
    },
  }),

  defineTool({
    name: 'get_short',
    title: 'Read a short',
    description:
      'The poll for a render, compact by default: status (draft | rendering | rendered | failed), error, problems (what the script breaks today; ' +
      'must be empty to render), words, estimatedSeconds, estimatedDropAtSeconds (when the drop sentence starts; compare with the drop time of the track), durationSeconds (the rendered video, when there is one), music {bpm, drops[{at, riseDb}], ' +
      'chosenDropSeconds}, and once rendered videoPath / voiceOnlyPath (local files) and urls. full:true adds the script and settings.',
    input: z.object({ id: shortId, full: z.boolean().default(false).describe('Also return the script and settings') }),
    kind: 'read',
    run: async ({ id, full }) => {
      const short = await caller().shorts.get({ id })
      // The row says 'rendering' only once the render is under way; the task knows from the call.
      const status = isTaskRunning(renderKey(id)) ? 'rendering' : short.status
      if (full) return { ...short, status }
      const {
        id: _id,
        status: _s,
        script: _script,
        direction: _d,
        chapters: _c,
        createdAt: _a,
        updatedAt: _u,
        seriesSlug: _ss,
        ...rest
      } = short
      return { id, status, ...rest }
    },
  }),
]
