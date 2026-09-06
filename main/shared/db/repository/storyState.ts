import { eq, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { storyState } from '../schema'

/**
 * A series' narration memory as one JSON blob per series rather than N
 * key/value rows. This module owns the (de)serialization boundary; every other
 * caller works with `StoryStateData`, never raw JSON text.
 */

/**
 * A narration line already spoken this chapter, as carried in memory. Only
 * `narration` is actually read back (continuityHint) — the rest is kept so the
 * window is inspectable when a chapter reads wrong.
 */
export interface RecentChunk {
  panelId: number
  narration: string
  emotion: string
  intensity: number
  openHook: string | null
  resolvedHook: string | null
}

export interface StoryStateData {
  totalSummary: string
  openHooks: string[]
  recentChunks: RecentChunk[]
  /**
   * Tiered chapter memory cursor (storyMemory.ts finalizeChapter): chapter
   * summaries up through this number have already been folded into
   * `totalSummary` and compressed away; chapters after it are kept in full
   * detail. Defaulted here so every existing row (written before this field
   * existed) backfills to 0 via `getStoryState`'s spread — no migration.
   */
  foldedThroughChapter: number
}

const DEFAULT_STATE: StoryStateData = { totalSummary: '', openHooks: [], recentChunks: [], foldedThroughChapter: 0 }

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

/**
 * Read-modify-write in one call, inside a transaction. Every mutation of this
 * blob is a read followed by a write of the WHOLE thing, so doing it caller-side
 * meant two statements racing each other: two callers interleaving their
 * select/upsert would silently drop one's change. Narration mutates this after
 * every batch (hooks + recent chunks), so the window was real.
 */
export function updateStoryState(
  seriesSlug: string,
  mutate: (state: StoryStateData) => StoryStateData,
): void {
  getDb().transaction(() => {
    putStoryState(seriesSlug, mutate(getStoryState(seriesSlug)))
  })
}

export function clearStoryState(seriesSlug: string): void {
  putStoryState(seriesSlug, { ...DEFAULT_STATE })
}

/**
 * Removes the row entirely, unlike `clearStoryState`, which RESETS it — that
 * one goes through `putStoryState`, an upsert, so it leaves a live row behind.
 *
 * That distinction is the whole reason this exists: `series.remove` used
 * clearStoryState and then failed with "FOREIGN KEY constraint failed",
 * because story_state.series_slug still referenced the series being deleted.
 */
export function deleteStoryState(seriesSlug: string): void {
  getDb().delete(storyState).where(eq(storyState.seriesSlug, seriesSlug)).run()
}
