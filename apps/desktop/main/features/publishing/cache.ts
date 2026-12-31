import * as connRepo from '~/shared/db/repository/connectors'
import * as pubRepo from '~/shared/db/repository/publishing'
import { invokeCapability } from '~/features/connectors/service'
import { ConnectorError } from '~/features/connectors/types'
import { parseJson } from './defaults'

/** Cache TTL: page opens show cached data immediately and only re-fetch when older than this. */
export const CACHE_STALE_MS = 10 * 60 * 1000

export const CACHE_RESOURCES = ['videos', 'playlists'] as const
export type CacheResource = (typeof CACHE_RESOURCES)[number]

export interface CachedVideo {
  id: string
  title: string
  description: string
  tags: string[]
  publishedAt?: string
  thumbnailUrl?: string
  privacyStatus?: string
  uploadStatus?: string
  processingStatus?: string
  duration?: string
}

export interface CachedPlaylist {
  id: string
  title: string
  description: string
  privacyStatus?: string
  itemCount?: number
}

function sqliteTimeMs(value: string | null | undefined): number | null {
  if (!value) return null
  const text = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`
  const ms = Date.parse(text)
  return Number.isNaN(ms) ? null : ms
}

export function isSyncStale(syncedAt: string | null | undefined, now = Date.now()): boolean {
  const ms = sqliteTimeMs(syncedAt)
  return ms === null || now - ms > CACHE_STALE_MS
}

export interface ResourceSyncState {
  syncedAt: string | null
  error: string | null
  stale: boolean
}

export function syncState(connectionId: number, resource: CacheResource): ResourceSyncState {
  const row = pubRepo.getSync(connectionId, resource)
  return {
    syncedAt: row?.syncedAt ?? null,
    error: row?.error ?? null,
    stale: isSyncStale(row?.syncedAt),
  }
}

export function readCachedVideos(connectionId: number): CachedVideo[] {
  return pubRepo
    .listCache(connectionId, 'videos')
    .map((r) => parseJson<CachedVideo | null>(r.data, null))
    .filter((v): v is CachedVideo => Boolean(v))
}

export function readCachedPlaylists(connectionId: number): CachedPlaylist[] {
  return pubRepo
    .listCache(connectionId, 'playlists')
    .map((r) => parseJson<CachedPlaylist | null>(r.data, null))
    .filter((p): p is CachedPlaylist => Boolean(p))
}

/**
 * Fetch the configured resources from the platform and replace the cache.
 * Never throws for a platform error: records it per resource and returns the
 * error lines so the UI can show what failed while keeping stale cache visible.
 */
export async function syncConnection(connectionId: number, resources: readonly CacheResource[] = CACHE_RESOURCES): Promise<string[]> {
  const connection = connRepo.getConnection(connectionId)
  if (!connection) throw new ConnectorError('rejected', `No connection ${connectionId}.`)
  const errors: string[] = []
  for (const resource of resources) {
    try {
      const capability = resource === 'videos' ? 'listVideos' : 'listPlaylists'
      const output = await invokeCapability({ connectionId, capability, input: {} })
      const items =
        resource === 'videos'
          ? ((output as { videos: Array<{ id: string }> }).videos ?? [])
          : ((output as { playlists: Array<{ id: string }> }).playlists ?? [])
      pubRepo.replaceCache(
        connectionId,
        connection.connectorId,
        resource,
        items.map((item) => ({ id: item.id, data: JSON.stringify(item) })),
        new Date().toISOString(),
      )
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      pubRepo.setSyncError(connectionId, resource, message)
      errors.push(`${resource}: ${message}`)
    }
  }
  return errors
}
