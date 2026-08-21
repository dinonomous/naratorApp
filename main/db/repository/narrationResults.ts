import { desc, eq } from 'drizzle-orm'
import { getDb } from '../index'
import { narrationResults, type NarrationResult, type NewNarrationResult } from '../schema'
import { listPanelsByChapter } from './panels'

export function insertNarrationResult(values: NewNarrationResult): NarrationResult {
  return getDb().insert(narrationResults).values(values).returning().get()
}

export function getLatestNarrationResult(panelId: number): NarrationResult | undefined {
  return getDb()
    .select()
    .from(narrationResults)
    .where(eq(narrationResults.panelId, panelId))
    .orderBy(desc(narrationResults.id))
    .limit(1)
    .get()
}

/**
 * No asset to clean up first — narration_results has no assetId column
 * itself, but audio_results FKs into it, so callers must delete dependent
 * audio_results (and their assets) before this, not after.
 */
export function deleteByPanel(panelId: number): void {
  getDb().delete(narrationResults).where(eq(narrationResults.panelId, panelId)).run()
}

/** One row per panel that has a narration result yet, in panel order. */
export function listLatestNarrationResultsByChapter(
  chapterId: number,
): (NarrationResult & { panelIndex: number })[] {
  const panels = listPanelsByChapter(chapterId)
  const out: (NarrationResult & { panelIndex: number })[] = []
  for (const panel of panels) {
    const result = getLatestNarrationResult(panel.id)
    if (result) out.push({ ...result, panelIndex: panel.panelIndex })
  }
  return out
}
