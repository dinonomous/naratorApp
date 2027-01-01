import { open } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { ConnectorError, type AdapterRequest, type ConnectorAdapter } from '../../types'
import {
  AddToPlaylistInput,
  AddToPlaylistOutput,
  UploadCaptionInput,
  UploadCaptionOutput,
  buildInsertResource,
  buildUpdateResource,
  classifyYouTubeError,
  GetPublicationOutput,
  ListPlaylistsOutput,
  ListTargetsOutput,
  ListVideosOutput,
  PublicationOutput,
  PublishVideoInput,
  UpdateMetadataInput,
  ValidateConnectionOutput,
  type ExistingVideo,
  type PublishVideoInput as PublishVideoInputType,
} from './meta'

/**
 * YouTube Data API v3 adapter. The only file that knows YouTube's HTTP shapes;
 * everything above sees capabilities (plan 38). Alias-free + electron-free so
 * it runs under plain node.
 */

const API = 'https://youtube.googleapis.com'
const UPLOAD_API = 'https://youtube.googleapis.com/upload/youtube/v3'
const CHUNK_BYTES = 8 * 1024 * 1024 // multiple of 256 KiB; YouTube's recommended unit
const MAX_RETRIES = 5

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function errorFromResponse(res: Response): Promise<ConnectorError> {
  const text = await res.text().catch(() => '')
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }
  return classifyYouTubeError(res.status, body ?? { error: { message: text || res.statusText } })
}

/** Never send a bearer token or video bytes to a host Google did not hand us. */
function trustedUploadUri(value: string | null): string {
  if (!value) throw new ConnectorError('network', 'YouTube did not return a resumable upload session URL.')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new ConnectorError('network', 'YouTube returned an invalid upload session URL.')
  }
  if (url.protocol !== 'https:' || (url.hostname !== 'googleapis.com' && !url.hostname.endsWith('.googleapis.com'))) {
    throw new ConnectorError('network', 'YouTube returned an unexpected upload session host.')
  }
  return url.toString()
}

async function apiJson<T>(req: AdapterRequest, url: string | URL, init: RequestInit = {}): Promise<T> {
  let res: Response
  try {
    res = await req.fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${req.accessToken}`,
        ...(init.headers as Record<string, string> | undefined),
      },
      // A redirect must not silently forward the bearer token to another origin.
      redirect: 'error',
      signal: req.signal,
    })
  } catch (err) {
    throw new ConnectorError('network', err instanceof Error ? err.message : String(err))
  }
  if (!res.ok) throw await errorFromResponse(res)
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

interface Channel {
  id: string
  snippet?: { title?: string; thumbnails?: { default?: { url?: string }; medium?: { url?: string } } }
  status?: { longUploadsStatus?: string }
}

async function channelMine(req: AdapterRequest): Promise<Channel> {
  const data = await apiJson<{ items?: Channel[] }>(req, `${API}/youtube/v3/channels?part=snippet,status&mine=true`)
  const channel = data.items?.[0]
  if (!channel) {
    throw new ConnectorError(
      'rejected',
      'This Google account has no YouTube channel yet — create one at youtube.com/create_channel, then reconnect.',
    )
  }
  return channel
}

async function validateConnection(req: AdapterRequest): Promise<unknown> {
  const channel = await channelMine(req)
  return ValidateConnectionOutput.parse({
    remoteId: channel.id,
    accountLabel: channel.snippet?.title ?? channel.id,
    avatarUrl: channel.snippet?.thumbnails?.medium?.url ?? channel.snippet?.thumbnails?.default?.url,
    longUploads: channel.status?.longUploadsStatus,
  })
}

async function listTargets(req: AdapterRequest): Promise<unknown> {
  const channel = await channelMine(req)
  return ListTargetsOutput.parse({
    targets: [{ id: channel.id, name: channel.snippet?.title ?? channel.id, detail: 'YouTube channel' }],
  })
}

function rangeEnd(rangeHeader: string | null): number | null {
  if (!rangeHeader) return null
  const m = /bytes=0-(\d+)/.exec(rangeHeader)
  return m ? Number(m[1]) : null
}

// shortcut: resumable session recovers within one run (308/Range + retry) but is not persisted across an app restart;
// store session URI + bytesSent on the publication row (plan 38) when cross-restart resume matters.
/** The resumable upload: start a session, PUT chunks, recover via 308/Range or a status query. */
async function resumableUpload(req: AdapterRequest, input: PublishVideoInputType): Promise<unknown> {
  const fh = await open(input.videoPath, 'r')
  try {
    const { size } = await fh.stat()
    if (size <= 0) throw new ConnectorError('bad_request', 'The video file is empty.')
    if (size > 256 * 1024 ** 3) throw new ConnectorError('rejected', "Video exceeds YouTube's 256 GiB upload limit.")

    const startUrl = new URL(`${UPLOAD_API}/videos`)
    startUrl.searchParams.set('uploadType', 'resumable')
    startUrl.searchParams.set('part', 'snippet,status')
    if (input.notifySubscribers !== undefined) startUrl.searchParams.set('notifySubscribers', String(input.notifySubscribers))

    const startRes = await req
      .fetch(startUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${req.accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': 'video/mp4',
          'X-Upload-Content-Length': String(size),
        },
        body: JSON.stringify(buildInsertResource(input)),
        redirect: 'error',
        signal: req.signal,
      })
      .catch((err) => {
        throw new ConnectorError('network', err instanceof Error ? err.message : String(err))
      })
    if (!startRes.ok) throw await errorFromResponse(startRes)
    const sessionUri = trustedUploadUri(startRes.headers.get('location'))

    let offset = 0
    let retries = 0
    req.onProgress?.(0)

    while (offset < size) {
      const chunkSize = Math.min(CHUNK_BYTES, size - offset)
      const buf = Buffer.allocUnsafe(chunkSize)
      const { bytesRead } = await fh.read(buf, 0, chunkSize, offset)
      if (bytesRead !== chunkSize) throw new ConnectorError('network', 'Could not read the whole video file; retry the upload.')

      let res: Response | null = null
      try {
        res = await req.fetch(sessionUri, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${req.accessToken}`,
            'Content-Type': 'video/mp4',
            'Content-Range': `bytes ${offset}-${offset + chunkSize - 1}/${size}`,
          },
          body: buf,
          // 308 Resume Incomplete is the normal chunk response — read it, never follow or error on it.
          redirect: 'manual',
          signal: req.signal,
        })
      } catch (err) {
        if (req.signal?.aborted) throw new ConnectorError('network', 'Upload cancelled')
        void err
      }

      if (res && (res.status === 200 || res.status === 201)) {
        const video = (await res.json()) as { id: string; status?: { privacyStatus?: string; uploadStatus?: string } }
        req.onProgress?.(100)
        return PublicationOutput.parse({
          remoteId: video.id,
          url: `https://youtu.be/${video.id}`,
          privacyStatus: video.status?.privacyStatus,
          uploadStatus: video.status?.uploadStatus,
        })
      }

      if (res && res.status === 308) {
        const end = rangeEnd(res.headers.get('range'))
        const next = end === null ? 0 : end + 1
        const madeProgress = next > offset
        offset = next
        if (madeProgress) {
          retries = 0
          req.onProgress?.(Math.round((offset / size) * 100))
        } else {
          // No Range / no forward progress: back off instead of hammering the session in a tight loop.
          retries += 1
          if (retries > MAX_RETRIES)
            throw new ConnectorError('network', 'Upload made no progress after repeated attempts; retry to resume.')
          await sleep(Math.min(1000 * 2 ** (retries - 1), 15_000))
        }
        continue
      }

      if (res && res.status !== 429 && res.status < 500) throw await errorFromResponse(res)

      retries += 1
      if (retries > MAX_RETRIES) {
        if (res) throw await errorFromResponse(res)
        throw new ConnectorError('network', 'Upload failed after repeated connection errors; retry to resume.')
      }
      await sleep(Math.min(1000 * 2 ** (retries - 1), 15_000))

      // Ask YouTube how many bytes it actually kept before the failed chunk.
      try {
        const probe = await req.fetch(sessionUri, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${req.accessToken}`,
            'Content-Length': '0',
            'Content-Range': `bytes */${size}`,
          },
          redirect: 'manual',
          signal: req.signal,
        })
        if (probe.status === 200 || probe.status === 201) {
          const video = (await probe.json()) as { id: string; status?: { privacyStatus?: string; uploadStatus?: string } }
          req.onProgress?.(100)
          return PublicationOutput.parse({
            remoteId: video.id,
            url: `https://youtu.be/${video.id}`,
            privacyStatus: video.status?.privacyStatus,
            uploadStatus: video.status?.uploadStatus,
          })
        }
        if (probe.status === 308) {
          const end = rangeEnd(probe.headers.get('range'))
          offset = end === null ? 0 : end + 1
          req.onProgress?.(Math.round((offset / size) * 100))
        } else if (probe.status === 404) {
          throw new ConnectorError('rejected', 'The upload session expired; retry the upload from the start.')
        }
      } catch (err) {
        if (err instanceof ConnectorError) throw err
        // Network still down; next loop retries the chunk.
      }
    }

    throw new ConnectorError('network', 'Upload finished sending but YouTube returned no video id.')
  } finally {
    await fh.close()
  }
}

async function updateMetadata(req: AdapterRequest, input: UpdateMetadataInput): Promise<unknown> {
  const current = await apiJson<{ items?: ExistingVideo[] }>(
    req,
    `${API}/youtube/v3/videos?part=snippet,status&id=${encodeURIComponent(input.remoteId)}`,
  )
  const existing = current.items?.[0]
  if (!existing) throw new ConnectorError('rejected', `YouTube video ${input.remoteId} was not found on this channel.`)
  const body = buildUpdateResource(existing, input)
  const updated = await apiJson<{ id: string; status?: { privacyStatus?: string; uploadStatus?: string } }>(
    req,
    `${API}/youtube/v3/videos?part=snippet,status`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify(body) },
  )
  return PublicationOutput.parse({
    remoteId: updated.id,
    url: `https://youtu.be/${updated.id}`,
    privacyStatus: updated.status?.privacyStatus,
    uploadStatus: updated.status?.uploadStatus,
  })
}

async function getPublication(req: AdapterRequest, input: { remoteId: string }): Promise<unknown> {
  const data = await apiJson<{
    items?: Array<{
      id: string
      status?: {
        uploadStatus?: string
        privacyStatus?: string
        failureReason?: string
        rejectionReason?: string
      }
      processingDetails?: { processingStatus?: string }
    }>
  }>(req, `${API}/youtube/v3/videos?part=status,processingDetails&id=${encodeURIComponent(input.remoteId)}`)
  const video = data.items?.[0]
  if (!video) throw new ConnectorError('rejected', `YouTube video ${input.remoteId} was not found.`)
  return GetPublicationOutput.parse({
    remoteId: video.id,
    url: `https://youtu.be/${video.id}`,
    uploadStatus: video.status?.uploadStatus,
    privacyStatus: video.status?.privacyStatus,
    processingStatus: video.processingDetails?.processingStatus,
    failureReason: video.status?.failureReason,
    rejectionReason: video.status?.rejectionReason,
  })
}

async function deletePublication(req: AdapterRequest, input: { remoteId: string }): Promise<unknown> {
  await apiJson(req, `${API}/youtube/v3/videos?id=${encodeURIComponent(input.remoteId)}`, { method: 'DELETE' })
  return { deleted: true }
}

interface PlaylistItemsPage {
  items?: Array<{ contentDetails?: { videoId?: string } }>
  nextPageToken?: string
}

interface VideoResource {
  id: string
  snippet?: {
    title?: string
    description?: string
    tags?: string[]
    publishedAt?: string
    thumbnails?: { default?: { url?: string }; medium?: { url?: string }; high?: { url?: string } }
  }
  status?: { privacyStatus?: string; uploadStatus?: string }
  processingDetails?: { processingStatus?: string }
  contentDetails?: { duration?: string }
}

async function listVideos(req: AdapterRequest): Promise<unknown> {
  const channel = await apiJson<{ items?: Array<{ contentDetails?: { relatedPlaylists?: { uploads?: string } } }> }>(
    req,
    `${API}/youtube/v3/channels?part=contentDetails&mine=true`,
  )
  const uploads = channel.items?.[0]?.contentDetails?.relatedPlaylists?.uploads
  if (!uploads) throw new ConnectorError('rejected', 'This channel has no uploads playlist.')

  // shortcut: the cache keeps the newest 200 uploads (4 pages); page further or add a load-more when channels exceed that.
  const ids: string[] = []
  let pageToken: string | undefined
  for (let page = 0; page < 4; page++) {
    const url = new URL(`${API}/youtube/v3/playlistItems`)
    url.searchParams.set('part', 'contentDetails')
    url.searchParams.set('playlistId', uploads)
    url.searchParams.set('maxResults', '50')
    if (pageToken) url.searchParams.set('pageToken', pageToken)
    const data = await apiJson<PlaylistItemsPage>(req, url)
    for (const item of data.items ?? []) {
      if (item.contentDetails?.videoId) ids.push(item.contentDetails.videoId)
    }
    if (!data.nextPageToken) break
    pageToken = data.nextPageToken
  }

  const videos: Array<Record<string, unknown>> = []
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50)
    const data = await apiJson<{ items?: VideoResource[] }>(
      req,
      `${API}/youtube/v3/videos?part=snippet,status,processingDetails,contentDetails&id=${encodeURIComponent(batch.join(','))}`,
    )
    const byId = new Map((data.items ?? []).map((v) => [v.id, v]))
    for (const id of batch) {
      const v = byId.get(id)
      if (!v) continue
      const thumbs = v.snippet?.thumbnails
      videos.push({
        id: v.id,
        title: v.snippet?.title ?? '',
        description: v.snippet?.description ?? '',
        tags: v.snippet?.tags ?? [],
        publishedAt: v.snippet?.publishedAt,
        thumbnailUrl: thumbs?.medium?.url ?? thumbs?.high?.url ?? thumbs?.default?.url,
        privacyStatus: v.status?.privacyStatus,
        uploadStatus: v.status?.uploadStatus,
        processingStatus: v.processingDetails?.processingStatus,
        duration: v.contentDetails?.duration,
      })
    }
  }
  return ListVideosOutput.parse({ videos })
}

interface PlaylistResource {
  id: string
  snippet?: { title?: string; description?: string }
  status?: { privacyStatus?: string }
  contentDetails?: { itemCount?: number }
}

async function listPlaylists(req: AdapterRequest): Promise<unknown> {
  const playlists: Array<Record<string, unknown>> = []
  let pageToken: string | undefined
  for (let page = 0; page < 5; page++) {
    const url = new URL(`${API}/youtube/v3/playlists`)
    url.searchParams.set('part', 'snippet,status,contentDetails')
    url.searchParams.set('mine', 'true')
    url.searchParams.set('maxResults', '50')
    if (pageToken) url.searchParams.set('pageToken', pageToken)
    const data = await apiJson<{ items?: PlaylistResource[]; nextPageToken?: string }>(req, url)
    for (const p of data.items ?? []) {
      playlists.push({
        id: p.id,
        title: p.snippet?.title ?? '',
        description: p.snippet?.description ?? '',
        privacyStatus: p.status?.privacyStatus,
        itemCount: p.contentDetails?.itemCount,
      })
    }
    if (!data.nextPageToken) break
    pageToken = data.nextPageToken
  }
  return ListPlaylistsOutput.parse({ playlists })
}

async function addToPlaylist(req: AdapterRequest, raw: unknown): Promise<unknown> {
  const input = AddToPlaylistInput.parse(raw)
  try {
    await apiJson(req, `${API}/youtube/v3/playlistItems?part=snippet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        snippet: { playlistId: input.playlistId, resourceId: { kind: 'youtube#video', videoId: input.remoteId } },
      }),
    })
  } catch (err) {
    // Already in the playlist is success for an idempotent retry.
    if (err instanceof ConnectorError && err.message.includes('videoAlreadyInPlaylist')) {
      return AddToPlaylistOutput.parse({ added: true })
    }
    throw err
  }
  return AddToPlaylistOutput.parse({ added: true })
}

async function uploadCaption(req: AdapterRequest, raw: unknown): Promise<unknown> {
  const input = UploadCaptionInput.parse(raw)
  const boundary = `narator_${randomBytes(12).toString('hex')}`
  const metadata = JSON.stringify({
    snippet: { videoId: input.remoteId, language: input.language, name: input.name },
  })
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    metadata,
    `--${boundary}`,
    'Content-Type: application/octet-stream',
    '',
    input.srt,
    `--${boundary}--`,
    '',
  ].join('\r\n')

  let res: Response
  try {
    res = await req.fetch(`${UPLOAD_API}/captions?part=snippet&uploadType=multipart`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${req.accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
      redirect: 'error',
      signal: req.signal,
    })
  } catch (err) {
    throw new ConnectorError('network', err instanceof Error ? err.message : String(err))
  }
  if (!res.ok) {
    const err = await errorFromResponse(res)
    // A retry after a lost response can find the track already there — return it.
    if (err.message.includes('captionExists')) {
      const data = await apiJson<{ items?: Array<{ id: string; snippet?: { language?: string; name?: string } }> }>(
        req,
        `${API}/youtube/v3/captions?part=snippet&videoId=${encodeURIComponent(input.remoteId)}`,
      )
      const existing = data.items?.find((c) => c.snippet?.language === input.language && c.snippet?.name === input.name)
      if (existing) return UploadCaptionOutput.parse({ captionId: existing.id, language: input.language, name: input.name })
    }
    throw err
  }
  const json = (await res.json()) as { id: string; snippet?: { language?: string; name?: string } }
  return UploadCaptionOutput.parse({
    captionId: json.id,
    language: json.snippet?.language ?? input.language,
    name: json.snippet?.name ?? input.name,
  })
}

export const youtubeAdapter: ConnectorAdapter = {
  async invoke(req) {
    try {
      switch (req.capability) {
        case 'validateConnection':
          return await validateConnection(req)
        case 'listTargets':
          return await listTargets(req)
        case 'publishVideo':
          return await resumableUpload(req, PublishVideoInput.parse(req.input))
        case 'updateMetadata':
          return await updateMetadata(req, UpdateMetadataInput.parse(req.input))
        case 'getPublication':
          return await getPublication(req, req.input as { remoteId: string })
        case 'deletePublication':
          return await deletePublication(req, req.input as { remoteId: string })
        case 'listVideos':
          return await listVideos(req)
        case 'listPlaylists':
          return await listPlaylists(req)
        case 'addToPlaylist':
          return await addToPlaylist(req, req.input)
        case 'uploadCaption':
          return await uploadCaption(req, req.input)
        default:
          throw new ConnectorError('unsupported', `${req.capability} is not supported by the YouTube connector.`)
      }
    } catch (err) {
      if (err instanceof ConnectorError) throw err
      throw new ConnectorError('network', err instanceof Error ? err.message : String(err))
    }
  },
}
