import { eq, sql } from 'drizzle-orm'
import { getDb } from '../index'
import { storyState } from '../schema'

/**
 * The three keys Python's `StoryState` key/value rows hold today
 * (`total_summary`, `open_hooks`, `recent_chunks`) — here as one JSON blob per
 * series instead of N rows. This module owns the (de)serialization boundary;
 * every other caller works with `StoryStateData`, never raw JSON text.
 */
export interface StoryStateData {
  totalSummary: string
  openHooks: string[]
  recentChunks: Record<string, unknown>[]
}

const DEFAULT_STATE: StoryStateData = { totalSummary: '', openHooks: [], recentChunks: [] }

export function getStoryState(seriesSlug: string): StoryStateData {
  const row = getDb().select().from(storyState).where(eq(storyState.seriesSlug, seriesSlug)).get()
  if (!row) return { ...DEFAULT_STATE }
  return { ...DEFAULT_STATE, ...JSON.parse(row.stateJson) }
}

/** Upserts the full state blob and bumps `version`. */
export function putStoryState(seriesSlug: string, data: StoryStateData): void {
  const stateJson = JSON.stringify(data)
  getDb()
    .insert(storyState)
    .values({ seriesSlug, stateJson, version: 1 })
    .onConflictDoUpdate({
      target: storyState.seriesSlug,
      set: { stateJson, version: sql`${storyState.version} + 1`, updatedAt: sql`(current_timestamp)` },
    })
    .run()
}

export function clearStoryState(seriesSlug: string): void {
  putStoryState(seriesSlug, { ...DEFAULT_STATE })
}
