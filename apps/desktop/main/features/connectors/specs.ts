import type { ConnectorSpec } from './types'
import { youtubeSpec } from './platforms/youtube/spec'

/**
 * The connector catalog. Adding a platform: a folder under platforms/ with
 * spec.ts (data) and adapter.ts (HTTP), a line here, a line in adapters.ts,
 * and its wizard section is rendered from the spec automatically.
 * Import-free and alias-free so the renderer value-imports it and checks run bare.
 */
export const CONNECTOR_SPECS = { youtube: youtubeSpec } satisfies Record<string, ConnectorSpec>

export type ConnectorId = keyof typeof CONNECTOR_SPECS

export const CONNECTOR_IDS = Object.keys(CONNECTOR_SPECS) as ConnectorId[]

export function specOf(id: string): ConnectorSpec | undefined {
  return (CONNECTOR_SPECS as Record<string, ConnectorSpec>)[id]
}
