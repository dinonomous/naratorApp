import { and, desc, eq, getTableColumns, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { audioResults, panels, type AudioResult, type NewAudioResult } from '../schema'

/** Replaces this panel's audio row rather than appending — see visionResults. */
export function insertAudioResult(values: NewAudioResult): AudioResult {
  return getDb().transaction((tx) => {
    tx.delete(audioResults).where(eq(audioResults.panelId, values.panelId)).run()
    return tx.insert(audioResults).values(values).returning().get()
  })
}

export function getLatestAudioResult(panelId: number): AudioResult | undefined {
  return getDb()
    .select()
    .from(audioResults)
    .where(eq(audioResults.panelId, panelId))
    .orderBy(desc(audioResults.id))
    .limit(1)
    .get()
}

/** Row delete only — the panel's scratch wav is removed by the caller (see chapterMaintenance.ts). */
export function deleteByPanel(panelId: number): void {
  getDb().delete(audioResults).where(eq(audioResults.panelId, panelId)).run()
}

/**
 * One row per panel that has audio, in panel order — the same one-statement
 * shape as `listLatestNarrationResultsByChapter`, for callers that need a
 * whole chapter's timing (the clip plan) rather than one panel's.
 */
export function listLatestAudioResultsByChapter(chapterId: number): (AudioResult & { panelIndex: number })[] {
  return getDb()
    .select({ ...getTableColumns(audioResults), panelIndex: panels.panelIndex })
    .from(audioResults)
    .innerJoin(panels, eq(panels.id, audioResults.panelId))
    .where(
      and(
        eq(panels.chapterId, chapterId),
        sql`${audioResults.id} = (SELECT MAX(a2.id) FROM audio_results a2 WHERE a2.panel_id = ${audioResults.panelId})`,
      ),
    )
    .orderBy(panels.panelIndex)
    .all()
}
