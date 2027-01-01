import { z } from 'zod'
import { caller, defineTool } from '../tool'

/**
 * Publishing orchestration tools (plan 38 follow-up): sources, defaults,
 * drafts and enqueueing. Drafts are the shared contract — the agent fills the
 * same rows the UI composer edits, and enqueueing is an explicit step. Create
 * may omit metadata: the app fills title/description (range chapter
 * timestamps included), playlists and captions from the series defaults.
 */

const sourceKind = z.enum(['chapter', 'range', 'recap', 'short'])
const visibility = z.enum(['private', 'unlisted', 'public'])

const metadataPatch = {
  title: z.string().optional(),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  visibility: visibility.optional(),
  scheduledAt: z.string().nullable().optional(),
  madeForKids: z.boolean().optional(),
  syntheticContent: z.boolean().nullable().optional(),
  categoryId: z.string().nullable().optional(),
  playlistIds: z.array(z.string()).optional(),
  uploadCaptions: z.boolean().optional().describe('Upload the timed SRT as captions; defaults to true for chapter/range sources'),
}

export const publishingTools = [
  defineTool({
    name: 'list_upload_sources',
    title: 'List publishable videos',
    description:
      'Every rendered video (chapters, ranges, recaps, shorts) that can be uploaded, with prefilled title, description (range descriptions include timed chapter sections), playlists and whether it was already uploaded.',
    input: z.object({ connectionId: z.number().int().optional() }),
    kind: 'read',
    run: ({ connectionId }) => caller().publish.sources({ connectionId }),
  }),
  defineTool({
    name: 'list_upload_jobs',
    title: 'List upload jobs',
    description: 'The upload queue and history (drafts, queued, uploading, done, failed) with errors and remote video ids.',
    input: z.object({}),
    kind: 'read',
    run: () => caller().publish.jobs(),
  }),
  defineTool({
    name: 'get_publish_defaults',
    title: 'Get series publishing defaults',
    description: 'Effective metadata defaults for a series and content kind (chapter, range, recap, short).',
    input: z.object({ series: z.string(), kind: sourceKind }),
    kind: 'read',
    run: ({ series, kind }) => caller().publish.defaults({ seriesSlug: series, kind }),
  }),
  defineTool({
    name: 'set_publish_defaults',
    title: 'Set series publishing defaults',
    description:
      "Update a series' metadata defaults (templates, tags, visibility, category, audience, playlists) for a content kind. Omitted fields are kept.",
    input: z.object({
      series: z.string(),
      kind: sourceKind,
      titleTemplate: z.string().nullable().optional(),
      descriptionTemplate: z.string().nullable().optional(),
      tags: z.array(z.string()).nullable().optional(),
      categoryId: z.string().nullable().optional(),
      visibility: visibility.nullable().optional(),
      madeForKids: z.boolean().nullable().optional(),
      syntheticContent: z.boolean().nullable().optional(),
      playlistIds: z.array(z.string()).nullable().optional(),
    }),
    kind: 'write',
    run: ({ series, ...rest }) => caller().publish.setDefaults({ seriesSlug: series, ...rest }),
  }),
  defineTool({
    name: 'autofill_upload_metadata',
    title: 'Autofill upload metadata with AI',
    description:
      'Generate a title (series name included, matching the series pattern), description (first lines as hook; measured chapter timestamps for ranges) and tags (consistent with previous uploads) for a rendered source. Optional userMessage asks for a different angle/style.',
    input: z.object({
      sourceKind,
      sourceId: z.string(),
      connectionId: z.number().int().optional(),
      userMessage: z.string().max(600).optional(),
      jobId: z.number().int().optional(),
    }),
    kind: 'write',
    perMinute: 10,
    run: ({ sourceKind: kind, sourceId, connectionId, userMessage, jobId }) =>
      caller().publish.generateMetadata({ sourceKind: kind, sourceId, connectionId, userMessage, jobId }),
  }),
  defineTool({
    name: 'create_upload_draft',
    title: 'Create an upload draft',
    description:
      'Create a draft upload for a rendered source (use list_upload_sources for sourceKind/sourceId). Metadata is optional — omitted fields come from the source/series defaults, including title, description with timed chapter sections, linked playlists and captions. Does not upload; enqueue_upload starts it.',
    input: z.object({
      connectionId: z.number().int(),
      sourceKind,
      sourceId: z.string(),
      metadata: z.object(metadataPatch).optional(),
    }),
    kind: 'write',
    run: ({ connectionId, sourceKind: kind, sourceId, metadata }) =>
      caller().publish.createJob({
        connectionId,
        sourceKind: kind,
        sourceId,
        metadata: metadata ?? {},
        queue: false,
        saveAsDefault: false,
      }),
  }),
  defineTool({
    name: 'update_upload_draft',
    title: 'Update an upload draft',
    description:
      'Edit any subset of a draft or failed upload job (title, description, tags, visibility, schedule, playlists, captions). Drafts/failed jobs only.',
    input: z.object({ id: z.number().int(), metadata: z.object(metadataPatch).optional(), saveAsDefault: z.boolean().optional() }),
    kind: 'write',
    run: ({ id, metadata, saveAsDefault }) =>
      caller().publish.updateJob({ id, metadata: metadata ?? {}, saveAsDefault: saveAsDefault ?? false }),
  }),
  defineTool({
    name: 'enqueue_upload',
    title: 'Start an upload',
    description:
      'Queue a draft (or retry a failed job) on the serialized upload worker. Uploads the video, captions (when enabled), then adds it to the selected playlists. The user should have reviewed the draft metadata.',
    input: z.object({ id: z.number().int() }),
    kind: 'write',
    perMinute: 20,
    run: ({ id }) => caller().publish.enqueueJob({ id }),
  }),
]
