import type { ConnectorAdapter } from './types'
import { youtubeAdapter } from './platforms/youtube/adapter'

/** id -> adapter, matching CONNECTOR_SPECS. */
export const CONNECTOR_ADAPTERS: Record<string, ConnectorAdapter> = {
  youtube: youtubeAdapter,
}
