import { randomUUID } from 'node:crypto'
import { shell } from 'electron'
import { z } from 'zod'
import { observable } from '@trpc/server/observable'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as connRepo from '~/shared/db/repository/connectors'
import * as pubRepo from '~/shared/db/repository/publishing'
import * as seriesRepo from '~/shared/db/repository/series'
import { remoteImageUrl } from '~/shared/storage/server'
import { invokeCapability } from '~/features/connectors/service'
import { ConnectorError } from '~/features/connectors/types'
import { readCachedPlaylists, readCachedVideos, syncConnection, syncState } from './cache'
import { parseJson } from './defaults'
import { effectiveDefaults, findSource, buildSources, saveAsDefault } from './sources'
import { generatePublishMetadata } from './generateMetadata'
import { cancelUploadJob, emitJobsChanged, kickUploadQueue, listJobViews, onUploadJobsChanged } from './queue'
import { jobView } from './view'

import type { UploadJob } from '~/shared/db/schema'
import type { UploadSource } from './sources'

const SOURCE_KINDS = ['chapter', 'range', 'recap', 'short'] as const
const VISIBILITY = ['private', 'unlisted', 'public'] as const

/** Any subset of publish fields: the composer sends all, agents can send only what they want to change. */
const MetadataPatch = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  visibility: z.enum(VISIBILITY).optional(),
  scheduledAt: z.string().nullable().optional(),
  madeForKids: z.boolean().optional(),
  syntheticContent: z.boolean().nullable().optional(),
  categoryId: z.string().nullable().optional(),
  playlistIds: z.array(z.string()).optional(),
  /** Upload the timed SRT as a caption track (chapter/range sources only). */
  uploadCaptions: z.boolean().optional(),
})

interface ResolvedMetadata {
  title: string
  description: string
  tags: string[]
  visibility: 'private' | 'unlisted' | 'public'
  scheduledAt: string | null
  madeForKids: boolean
  syntheticContent: boolean | null
  categoryId: string | null
  playlistIds: string[]
  uploadCaptions: boolean
}

function sourceDefaults(source: UploadSource): ResolvedMetadata {
  return {
    title: source.title,
    description: source.description,
    tags: source.tags,
    visibility: source.visibility,
    scheduledAt: null,
    madeForKids: source.madeForKids,
    syntheticContent: source.syntheticContent ?? null,
    categoryId: source.categoryId,
    playlistIds: source.playlistIds,
    uploadCaptions: source.kind === 'chapter' || source.kind === 'range',
  }
}

function jobDefaults(job: UploadJob): ResolvedMetadata {
  return {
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
  }
}

function mergeMetadata(base: ResolvedMetadata, patch: z.infer<typeof MetadataPatch>): ResolvedMetadata {
  return {
    title: patch.title ?? base.title,
    description: patch.description ?? base.description,
    tags: patch.tags ?? base.tags,
    visibility: patch.visibility ?? base.visibility,
    scheduledAt: patch.scheduledAt !== undefined ? patch.scheduledAt : base.scheduledAt,
    madeForKids: patch.madeForKids ?? base.madeForKids,
    syntheticContent: patch.syntheticContent !== undefined ? patch.syntheticContent : base.syntheticContent,
    categoryId: patch.categoryId !== undefined ? patch.categoryId : base.categoryId,
    playlistIds: patch.playlistIds ?? base.playlistIds,
    uploadCaptions: patch.uploadCaptions ?? base.uploadCaptions,
  }
}

function validateMetadata(input: ResolvedMetadata): void {
  if (input.title.length < 1) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Title cannot be empty.' })
  if (input.title.length > 100) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Title must be 100 characters or fewer.' })
  if (/[<>]/.test(input.title)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Title cannot contain < or >.' })
  if (input.description.length > 5000)
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Description must be 5000 characters or fewer.' })
  if (/[<>]/.test(input.description)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Description cannot contain < or >.' })
  if (input.scheduledAt && Number.isNaN(Date.parse(input.scheduledAt))) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Scheduled date is not a valid date/time.' })
  }
}

function toTrpcError(err: unknown): never {
  if (err instanceof ConnectorError) {
    const code =
      err.kind === 'reauth'
        ? 'UNAUTHORIZED'
        : err.kind === 'rate'
          ? 'TOO_MANY_REQUESTS'
          : err.kind === 'unsupported'
            ? 'METHOD_NOT_SUPPORTED'
            : err.kind === 'bad_request' || err.kind === 'rejected'
              ? 'BAD_REQUEST'
              : 'INTERNAL_SERVER_ERROR'
    throw new TRPCError({ code, message: err.message })
  }
  throw err
}

function requireSeries(slug: string) {
  const series = seriesRepo.getSeries(slug)
  if (!series) throw new TRPCError({ code: 'NOT_FOUND', message: `No series ${slug}.` })
  return series
}

function requireConnection(connectionId: number) {
  const connection = connRepo.getConnection(connectionId)
  if (!connection) throw new TRPCError({ code: 'NOT_FOUND', message: `No connection ${connectionId}.` })
  return connection
}

function defaultMetaFields(input: ResolvedMetadata) {
  return {
    title: input.title,
    description: input.description,
    tags: input.tags,
    visibility: input.visibility,
    scheduledAt: input.scheduledAt,
    madeForKids: input.madeForKids,
    syntheticContent: input.syntheticContent,
    categoryId: input.categoryId,
    playlistIds: input.playlistIds,
  }
}

export const publishingRouter = router({
  /** Everything the YouTube page needs for one connection (cached lists + sync state + playlist links). */
  overview: publicProcedure.input(z.object({ connectionId: z.number().int().optional() }).optional()).query(({ input }) => {
    const connections = connRepo
      .listConnections()
      .filter((c) => c.connectorId === 'youtube')
      .map((c) => {
        const meta = parseJson<{ avatarUrl?: string }>(c.meta, {})
        return {
          id: c.id,
          label: c.label,
          remoteId: c.remoteId,
          status: c.status,
          avatarUrl: meta.avatarUrl ? remoteImageUrl(meta.avatarUrl) : null,
        }
      })
    const chosen =
      (input?.connectionId ? connections.find((c) => c.id === input.connectionId) : undefined) ??
      connections.find((c) => c.status === 'active') ??
      connections[0]
    const series = seriesRepo.listSeries().map((s) => ({ slug: s.slug, title: s.title || s.slug }))
    if (!chosen) {
      return { connections, connectionId: null, videos: [], playlists: [], syncs: null, links: [], series, needsSync: false }
    }
    const syncs = { videos: syncState(chosen.id, 'videos'), playlists: syncState(chosen.id, 'playlists') }
    return {
      connections,
      connectionId: chosen.id,
      // Thumbnails go through the local disk cache so YouTube's CDN isn't hit on every page load.
      videos: readCachedVideos(chosen.id).map((v) => ({
        ...v,
        thumbnailUrl: v.thumbnailUrl ? remoteImageUrl(v.thumbnailUrl) : undefined,
      })),
      playlists: readCachedPlaylists(chosen.id),
      syncs,
      links: pubRepo.listPlaylistLinks(chosen.id).map((l) => ({
        id: l.id,
        seriesSlug: l.seriesSlug,
        seriesTitle: seriesRepo.getSeries(l.seriesSlug)?.title || l.seriesSlug,
        playlistId: l.playlistId,
        isDefault: l.isDefault,
      })),
      series,
      needsSync: syncs.videos.stale || syncs.playlists.stale,
    }
  }),

  /** Fetch videos + playlists from YouTube and replace the cache. Never throws for a platform error; returns them. */
  sync: publicProcedure.input(z.object({ connectionId: z.number().int() })).mutation(async ({ input }) => {
    try {
      const errors = await syncConnection(input.connectionId)
      return { errors }
    } catch (err) {
      toTrpcError(err)
    }
  }),

  linkPlaylist: publicProcedure
    .input(z.object({ seriesSlug: z.string(), connectionId: z.number().int(), playlistId: z.string() }))
    .mutation(({ input }) => {
      requireSeries(input.seriesSlug)
      requireConnection(input.connectionId)
      const playlist = readCachedPlaylists(input.connectionId).find((p) => p.id === input.playlistId)
      if (!playlist) throw new TRPCError({ code: 'NOT_FOUND', message: 'Refresh YouTube data and pick a playlist from the list.' })
      pubRepo.linkPlaylist({ seriesSlug: input.seriesSlug, connectionId: input.connectionId, playlistId: input.playlistId })
      return { ok: true }
    }),

  unlinkPlaylist: publicProcedure
    .input(z.object({ seriesSlug: z.string(), connectionId: z.number().int(), playlistId: z.string() }))
    .mutation(({ input }) => {
      pubRepo.unlinkPlaylist(input.seriesSlug, input.connectionId, input.playlistId)
      return { ok: true }
    }),

  /** Effective defaults for a series + source kind (used by the composer/agent). */
  defaults: publicProcedure.input(z.object({ seriesSlug: z.string(), kind: z.enum(SOURCE_KINDS) })).query(({ input }) => {
    requireSeries(input.seriesSlug)
    return effectiveDefaults(input.seriesSlug, input.kind)
  }),

  setDefaults: publicProcedure
    .input(
      z.object({
        seriesSlug: z.string(),
        kind: z.enum(SOURCE_KINDS),
        titleTemplate: z.string().nullable().optional(),
        descriptionTemplate: z.string().nullable().optional(),
        tags: z.array(z.string()).nullable().optional(),
        categoryId: z.string().nullable().optional(),
        visibility: z.enum(VISIBILITY).nullable().optional(),
        madeForKids: z.boolean().nullable().optional(),
        syntheticContent: z.boolean().nullable().optional(),
        playlistIds: z.array(z.string()).nullable().optional(),
      }),
    )
    .mutation(({ input }) => {
      requireSeries(input.seriesSlug)
      const { seriesSlug, kind, ...values } = input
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
      if (values.titleTemplate !== undefined) patch.titleTemplate = values.titleTemplate
      if (values.descriptionTemplate !== undefined) patch.descriptionTemplate = values.descriptionTemplate
      if (values.tags !== undefined) patch.tagsJson = values.tags ? JSON.stringify(values.tags) : null
      if (values.categoryId !== undefined) patch.categoryId = values.categoryId
      if (values.visibility !== undefined) patch.visibility = values.visibility
      if (values.madeForKids !== undefined) patch.madeForKids = values.madeForKids
      if (values.syntheticContent !== undefined) patch.syntheticContent = values.syntheticContent
      if (values.playlistIds !== undefined) patch.playlistIdsJson = values.playlistIds ? JSON.stringify(values.playlistIds) : null
      pubRepo.setPublishDefaults(seriesSlug, kind, patch)
      return effectiveDefaults(seriesSlug, kind)
    }),

  /** Rendered videos that can be published, prefilled from their series' defaults. */
  sources: publicProcedure
    .input(z.object({ connectionId: z.number().int().optional() }).optional())
    .query(async ({ input }) => buildSources(input?.connectionId)),

  /**
   * AI autofill for title/description/tags: consistent with the series' prior
   * uploads (same title pattern, description voice, tags), with a timed
   * chapter block for ranges. An optional user message overrides the style.
   */
  generateMetadata: publicProcedure
    .input(
      z.object({
        connectionId: z.number().int().optional(),
        sourceKind: z.enum(SOURCE_KINDS),
        sourceId: z.string(),
        current: MetadataPatch.optional(),
        userMessage: z.string().max(600).optional(),
        jobId: z.number().int().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const source = await findSource(input.sourceKind, input.sourceId, input.connectionId)
      if (!source) throw new TRPCError({ code: 'NOT_FOUND', message: 'That rendered video no longer exists.' })
      const meta = mergeMetadata(sourceDefaults(source), input.current ?? {})
      try {
        return await generatePublishMetadata({
          source,
          current: { title: meta.title, description: meta.description, tags: meta.tags },
          jobId: input.jobId,
          userMessage: input.userMessage?.trim() || undefined,
        })
      } catch (err) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: err instanceof Error ? err.message : String(err) })
      }
    }),

  jobs: publicProcedure.query(() => listJobViews()),

  events: publicProcedure.subscription(() =>
    observable<ReturnType<typeof listJobViews>>((emit) => {
      emit.next(listJobViews())
      return onUploadJobsChanged((jobs) => emit.next(jobs))
    }),
  ),

  createJob: publicProcedure
    .input(
      z.object({
        connectionId: z.number().int(),
        sourceKind: z.enum(SOURCE_KINDS),
        sourceId: z.string(),
        queue: z.boolean().default(false),
        saveAsDefault: z.boolean().default(false),
        metadata: MetadataPatch.default({}),
      }),
    )
    .mutation(async ({ input }) => {
      const connection = requireConnection(input.connectionId)
      if (input.queue && connection.status !== 'active') {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Reconnect YouTube before uploading.' })
      }
      const source = await findSource(input.sourceKind, input.sourceId, input.connectionId)
      if (!source) throw new TRPCError({ code: 'NOT_FOUND', message: 'That rendered video no longer exists.' })
      const meta = mergeMetadata(sourceDefaults(source), input.metadata)
      validateMetadata(meta)
      if (meta.uploadCaptions && source.kind !== 'chapter' && source.kind !== 'range') {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Captions can only be uploaded for chapter and range videos.' })
      }
      const fields = defaultMetaFields(meta)
      const job = pubRepo.insertUploadJob({
        connectionId: input.connectionId,
        seriesSlug: source.seriesSlug,
        sourceKind: input.sourceKind,
        sourceId: input.sourceId,
        videoAssetId: source.videoAssetId,
        ...fields,
        tagsJson: JSON.stringify(fields.tags),
        playlistIdsJson: JSON.stringify(fields.playlistIds),
        uploadCaptions: meta.uploadCaptions,
        status: input.queue ? 'queued' : 'draft',
        idempotencyKey: randomUUID(),
      })
      if (input.saveAsDefault) {
        saveAsDefault(source.seriesSlug, input.sourceKind, {
          tags: fields.tags,
          categoryId: fields.categoryId ?? undefined,
          visibility: fields.visibility,
          madeForKids: fields.madeForKids,
          syntheticContent: fields.syntheticContent ?? undefined,
          playlistIds: fields.playlistIds,
        })
      }
      if (input.queue) kickUploadQueue()
      emitJobsChanged()
      return jobView(job)
    }),

  updateJob: publicProcedure
    .input(
      z.object({
        id: z.number().int(),
        metadata: MetadataPatch.default({}),
        saveAsDefault: z.boolean().default(false),
      }),
    )
    .mutation(({ input }) => {
      const job = pubRepo.getUploadJob(input.id)
      if (!job) throw new TRPCError({ code: 'NOT_FOUND', message: `No upload job ${input.id}.` })
      if (job.status !== 'draft' && job.status !== 'failed') {
        throw new TRPCError({ code: 'CONFLICT', message: 'Only draft or failed uploads can be edited.' })
      }
      const meta = mergeMetadata(jobDefaults(job), input.metadata)
      validateMetadata(meta)
      if (meta.uploadCaptions && job.sourceKind !== 'chapter' && job.sourceKind !== 'range') {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Captions can only be uploaded for chapter and range videos.' })
      }
      const fields = defaultMetaFields(meta)
      const updated = pubRepo.updateUploadJob(job.id, {
        ...fields,
        tagsJson: JSON.stringify(fields.tags),
        playlistIdsJson: JSON.stringify(fields.playlistIds),
        uploadCaptions: meta.uploadCaptions,
      })!
      if (input.saveAsDefault && job.seriesSlug) {
        saveAsDefault(job.seriesSlug, job.sourceKind, {
          tags: fields.tags,
          categoryId: fields.categoryId ?? undefined,
          visibility: fields.visibility,
          madeForKids: fields.madeForKids,
          syntheticContent: fields.syntheticContent ?? undefined,
          playlistIds: fields.playlistIds,
        })
      }
      emitJobsChanged()
      return jobView(updated)
    }),

  enqueueJob: publicProcedure.input(z.object({ id: z.number().int() })).mutation(({ input }) => {
    const job = pubRepo.getUploadJob(input.id)
    if (!job) throw new TRPCError({ code: 'NOT_FOUND', message: `No upload job ${input.id}.` })
    if (job.status !== 'draft' && job.status !== 'failed') {
      throw new TRPCError({ code: 'CONFLICT', message: 'This upload is already queued or finished.' })
    }
    const connection = requireConnection(job.connectionId)
    if (connection.status !== 'active') throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Reconnect YouTube before uploading.' })
    const updated = pubRepo.updateUploadJob(job.id, {
      status: 'queued',
      error: null,
      errorKind: null,
      progress: job.remoteId ? 100 : 0,
    })!
    kickUploadQueue()
    emitJobsChanged()
    return jobView(updated)
  }),

  cancelJob: publicProcedure.input(z.object({ id: z.number().int() })).mutation(({ input }) => {
    const job = pubRepo.getUploadJob(input.id)
    if (!job) throw new TRPCError({ code: 'NOT_FOUND', message: `No upload job ${input.id}.` })
    if (job.status === 'uploading') {
      cancelUploadJob(job.id)
    } else if (job.status === 'queued') {
      pubRepo.updateUploadJob(job.id, { status: 'failed', error: 'Upload cancelled.', errorKind: 'cancelled' })
      emitJobsChanged()
    }
    return { ok: true }
  }),

  deleteJob: publicProcedure.input(z.object({ id: z.number().int() })).mutation(({ input }) => {
    const job = pubRepo.getUploadJob(input.id)
    if (!job) return { ok: true }
    if (job.status === 'uploading' || job.status === 'queued') {
      throw new TRPCError({ code: 'CONFLICT', message: 'Cancel the upload before removing it.' })
    }
    pubRepo.deleteUploadJob(job.id)
    emitJobsChanged()
    return { ok: true }
  }),

  /** Open a YouTube video in the system browser (renderer window.open/a target=_blank is denied). */
  openVideo: publicProcedure.input(z.object({ remoteId: z.string().min(1) })).mutation(async ({ input }) => {
    await shell.openExternal(`https://www.youtube.com/watch?v=${encodeURIComponent(input.remoteId)}`)
    return { ok: true }
  }),

  /** Edit an already-uploaded video's metadata; refreshes cache stamp so the Videos tab re-syncs. */
  updateVideoMetadata: publicProcedure
    .input(
      z.object({
        connectionId: z.number().int(),
        remoteId: z.string(),
        title: z.string(),
        description: z.string().default(''),
        visibility: z.enum(VISIBILITY).default('private'),
        tags: z.array(z.string()).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      requireConnection(input.connectionId)
      validateMetadata({
        ...input,
        tags: input.tags ?? [],
        scheduledAt: null,
        madeForKids: false,
        syntheticContent: null,
        categoryId: null,
        playlistIds: [],
        uploadCaptions: false,
      })
      try {
        await invokeCapability({
          connectionId: input.connectionId,
          capability: 'updateMetadata',
          input: {
            remoteId: input.remoteId,
            title: input.title,
            description: input.description,
            visibility: input.visibility,
            ...(input.tags ? { tags: input.tags } : {}),
          },
        })
        pubRepo.invalidateSyncs(input.connectionId, 'videos')
        return { ok: true }
      } catch (err) {
        toTrpcError(err)
      }
    }),

  deleteVideo: publicProcedure.input(z.object({ connectionId: z.number().int(), remoteId: z.string() })).mutation(async ({ input }) => {
    requireConnection(input.connectionId)
    try {
      await invokeCapability({ connectionId: input.connectionId, capability: 'deletePublication', input: { remoteId: input.remoteId } })
      pubRepo.invalidateSyncs(input.connectionId, 'videos')
      return { ok: true }
    } catch (err) {
      toTrpcError(err)
    }
  }),
})
