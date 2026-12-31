import { z } from 'zod'
import { ConnectorError } from '../../types'

/**
 * YouTube Data API v3 limits and request shapes (see docs/plans/desktop/38-youtube-reference.md).
 * Pure and alias-free: tools/checks asserts the limit logic and the update-merge rule.
 */

export const TITLE_MAX = 100
export const DESCRIPTION_MAX = 5000
export const TAGS_MAX = 500
export const DEFAULT_CATEGORY_ID = '24' // Entertainment

/** Title: 1..100 chars, no `<` or `>`. */
export function titleProblem(title: string): string | null {
  if (title.length < 1) return 'Title cannot be empty.'
  if (title.length > TITLE_MAX) return `Title is ${title.length} characters; YouTube allows ${TITLE_MAX}.`
  if (/[<>]/.test(title)) return 'Title cannot contain < or >.'
  return null
}

/** Description: <= 5000 chars, no `<` or `>`. */
export function descriptionProblem(description: string): string | null {
  if (description.length > DESCRIPTION_MAX) return `Description is ${description.length} characters; YouTube allows ${DESCRIPTION_MAX}.`
  if (/[<>]/.test(description)) return 'Description cannot contain < or >.'
  return null
}

/** YouTube counts tags as one quoted string list: spaces between tags + 2 per tag with a space. */
export function tagsLength(tags: string[]): number {
  return tags.reduce((sum, tag, i) => sum + tag.length + (tag.includes(' ') ? 2 : 0) + (i > 0 ? 1 : 0), 0)
}

export function tagsProblem(tags: string[]): string | null {
  if (tagsLength(tags) > TAGS_MAX) return `Tags total ${tagsLength(tags)} characters when YouTube counts them; the limit is ${TAGS_MAX}.`
  return null
}

export const PublishVideoInput = z.object({
  videoPath: z.string().min(1).describe('Local path to the video file to upload'),
  title: z.string().superRefine((v, ctx) => void (titleProblem(v) && ctx.addIssue({ code: 'custom', message: titleProblem(v)! }))),
  description: z
    .string()
    .default('')
    .superRefine((v, ctx) => void (descriptionProblem(v) && ctx.addIssue({ code: 'custom', message: descriptionProblem(v)! }))),
  tags: z
    .array(z.string())
    .default([])
    .superRefine((v, ctx) => void (tagsProblem(v) && ctx.addIssue({ code: 'custom', message: tagsProblem(v)! }))),
  visibility: z.enum(['private', 'unlisted', 'public']).default('private'),
  scheduledAt: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), 'Use an ISO 8601 date/time')
    .describe('ISO 8601 datetime; requires visibility private')
    .optional(),
  categoryId: z.string().default(DEFAULT_CATEGORY_ID),
  madeForKids: z.boolean().describe('COPPA audience declaration (required by YouTube)'),
  syntheticContent: z.boolean().optional().describe('Disclose realistic altered or synthetic content'),
  notifySubscribers: z.boolean().optional(),
})

export type PublishVideoInput = z.infer<typeof PublishVideoInput>

export const UpdateMetadataInput = z.object({
  remoteId: z.string().min(1),
  title: z.string().optional(),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  categoryId: z.string().optional(),
  visibility: z.enum(['private', 'unlisted', 'public']).optional(),
  scheduledAt: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), 'Use an ISO 8601 date/time')
    .optional(),
  madeForKids: z.boolean().optional(),
  syntheticContent: z.boolean().optional(),
})

export type UpdateMetadataInput = z.infer<typeof UpdateMetadataInput>

export const ValidateConnectionOutput = z.object({
  remoteId: z.string(),
  accountLabel: z.string(),
  avatarUrl: z.string().optional(),
  longUploads: z.string().optional(),
})

export const ListTargetsOutput = z.object({
  targets: z.array(z.object({ id: z.string(), name: z.string(), detail: z.string().optional() })),
})

export const PublicationOutput = z.object({
  remoteId: z.string(),
  url: z.string(),
  privacyStatus: z.string().optional(),
  uploadStatus: z.string().optional(),
})

export const GetPublicationOutput = z.object({
  remoteId: z.string(),
  url: z.string(),
  uploadStatus: z.string().optional(),
  processingStatus: z.string().optional(),
  privacyStatus: z.string().optional(),
  failureReason: z.string().optional(),
  rejectionReason: z.string().optional(),
})

export const DeletePublicationOutput = z.object({ deleted: z.boolean() })

export const ListVideosOutput = z.object({
  videos: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      description: z.string(),
      tags: z.array(z.string()),
      publishedAt: z.string().optional(),
      thumbnailUrl: z.string().optional(),
      privacyStatus: z.string().optional(),
      uploadStatus: z.string().optional(),
      processingStatus: z.string().optional(),
      duration: z.string().optional(),
    }),
  ),
})

export const ListPlaylistsOutput = z.object({
  playlists: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      description: z.string(),
      privacyStatus: z.string().optional(),
      itemCount: z.number().optional(),
    }),
  ),
})

export const AddToPlaylistInput = z.object({ remoteId: z.string().min(1), playlistId: z.string().min(1) })
export const AddToPlaylistOutput = z.object({ added: z.boolean() })

export const UploadCaptionInput = z.object({
  remoteId: z.string().min(1),
  language: z.string().min(2).default('en'),
  name: z.string().min(1).max(150).default('English'),
  srt: z.string().min(1),
})
export const UploadCaptionOutput = z.object({ captionId: z.string(), language: z.string(), name: z.string() })

/** The `Video` resource body for videos.insert. */
export function buildInsertResource(input: PublishVideoInput) {
  const scheduled = Boolean(input.scheduledAt)
  return {
    snippet: {
      title: input.title,
      description: input.description,
      tags: input.tags,
      categoryId: input.categoryId,
    },
    status: {
      privacyStatus: scheduled ? 'private' : input.visibility,
      ...(scheduled ? { publishAt: input.scheduledAt } : {}),
      selfDeclaredMadeForKids: input.madeForKids,
      ...(input.syntheticContent === undefined ? {} : { containsSyntheticMedia: input.syntheticContent }),
    },
  }
}

/** The parts of a Video resource returned by videos.list that videos.update must echo back. */
export interface ExistingVideo {
  id: string
  snippet?: {
    title?: string
    description?: string
    tags?: string[]
    categoryId?: string
    defaultLanguage?: string
    defaultAudioLanguage?: string
  }
  status?: {
    privacyStatus?: string
    embeddable?: boolean
    publicStatsViewable?: boolean
    license?: string
    selfDeclaredMadeForKids?: boolean
    publishAt?: string
  }
}

/**
 * videos.update clears omitted fields, so build the full snippet/status from
 * the fetched current resource plus the requested changes. `syntheticContent`
 * is not returned by videos.list, so it is only sent when the caller sets it
 * (omitting it preserves the existing value).
 */
export function buildUpdateResource(current: ExistingVideo, input: UpdateMetadataInput) {
  const s = current.snippet ?? {}
  const st = current.status ?? {}
  const title = input.title ?? s.title ?? ''
  const categoryId = input.categoryId ?? s.categoryId ?? DEFAULT_CATEGORY_ID
  const snippet: Record<string, unknown> = {
    title,
    description: input.description ?? s.description ?? '',
    categoryId,
    ...(s.tags && s.tags.length ? { tags: input.tags ?? s.tags } : input.tags ? { tags: input.tags } : {}),
    ...(s.defaultLanguage ? { defaultLanguage: s.defaultLanguage } : {}),
    ...(s.defaultAudioLanguage ? { defaultAudioLanguage: s.defaultAudioLanguage } : {}),
  }
  const visibility = input.scheduledAt ? 'private' : (input.visibility ?? st.privacyStatus ?? 'private')
  const status: Record<string, unknown> = {
    privacyStatus: visibility,
    embeddable: st.embeddable ?? true,
    publicStatsViewable: st.publicStatsViewable ?? true,
    license: st.license ?? 'youtube',
    selfDeclaredMadeForKids: input.madeForKids ?? st.selfDeclaredMadeForKids ?? false,
    ...(input.syntheticContent === undefined ? {} : { containsSyntheticMedia: input.syntheticContent }),
    ...(input.scheduledAt ? { publishAt: input.scheduledAt } : st.publishAt && visibility === 'private' ? { publishAt: st.publishAt } : {}),
  }
  if (input.tags !== undefined) snippet.tags = input.tags
  return { id: current.id, snippet, status }
}

/**
 * Map a YouTube API error body to a connector error kind. A bare 403 is
 * ambiguous, so the reason (`error.errors[0].reason`) decides.
 */
export function classifyYouTubeError(status: number, body: unknown): ConnectorError {
  const parsed = body as { error?: { message?: string; errors?: Array<{ reason?: string; message?: string }>; status?: string } } | null
  const first = parsed?.error?.errors?.[0]
  const reason = first?.reason ?? parsed?.error?.status ?? ''
  const detail = first?.message ?? parsed?.error?.message ?? `HTTP ${status}`
  const message = `${reason ? `${reason}: ` : ''}${detail}`

  if (status === 401) return new ConnectorError('unauthorized', message)
  if (reason === 'youtubeSignupRequired') return new ConnectorError('rejected', 'This Google account has no YouTube channel yet.')
  if (reason === 'quotaExceeded')
    return new ConnectorError(
      'quota',
      "YouTube's daily API quota for this Google Cloud project is used up; it resets at midnight Pacific Time.",
    )
  if (reason === 'uploadLimitExceeded') return new ConnectorError('quota', 'This YouTube channel reached its own daily upload limit.')
  if (reason === 'rateLimitExceeded' || reason === 'userRequestsExceedRateLimit' || reason === 'uploadRateLimitExceeded' || status === 429)
    return new ConnectorError('rate', message)
  if (
    reason === 'forbiddenPrivacySetting' ||
    reason === 'forbiddenLicenseSetting' ||
    reason === 'invalidTitle' ||
    reason === 'invalidDescription' ||
    reason === 'invalidTags'
  )
    return new ConnectorError('rejected', message)
  // Only a scope/auth 403 means the connection itself is broken; other 403s (video/channel specific) must not disable it.
  if (reason === 'insufficientPermissions') return new ConnectorError('reauth', message)
  if (status === 403) return new ConnectorError('rejected', message)
  if (status === 400 || status === 404 || status === 409 || status === 412) return new ConnectorError('rejected', message)
  if (status === 413) return new ConnectorError('rejected', message)
  if (status >= 500) return new ConnectorError('network', message)
  return new ConnectorError('network', message)
}
