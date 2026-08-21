import { desc, eq } from 'drizzle-orm'
import { getDb } from '../index'
import { audioResults, type AudioResult, type NewAudioResult } from '../schema'

export function insertAudioResult(values: NewAudioResult): AudioResult {
  return getDb().insert(audioResults).values(values).returning().get()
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
