import { desc, eq } from 'drizzle-orm'
import { getDb } from '../index'
import { visionResults, type NewVisionResult, type VisionResult } from '../schema'
import { listPanelsByChapter } from './panels'

export function insertVisionResult(values: NewVisionResult): VisionResult {
  return getDb().insert(visionResults).values(values).returning().get()
}

export function getLatestVisionResult(panelId: number): VisionResult | undefined {
  return getDb()
    .select()
    .from(visionResults)
    .where(eq(visionResults.panelId, panelId))
    .orderBy(desc(visionResults.id))
    .limit(1)
    .get()
}

/** No asset to clean up first — vision_results has no assetId column. */
export function deleteByPanel(panelId: number): void {
  getDb().delete(visionResults).where(eq(visionResults.panelId, panelId)).run()
}

/** One row per panel that has a vision result yet (panels not yet processed are omitted). */
export function listLatestVisionResultsByChapter(
  chapterId: number,
): (VisionResult & { panelIndex: number })[] {
  const panels = listPanelsByChapter(chapterId)
  const out: (VisionResult & { panelIndex: number })[] = []
  for (const panel of panels) {
    const result = getLatestVisionResult(panel.id)
    if (result) out.push({ ...result, panelIndex: panel.panelIndex })
  }
  return out
}
