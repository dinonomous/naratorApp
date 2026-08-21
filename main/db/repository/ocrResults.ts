import { desc, eq } from 'drizzle-orm'
import { getDb } from '../index'
import { ocrResults, type NewOcrResult, type OcrResult } from '../schema'

export function insertOcrResult(values: NewOcrResult): OcrResult {
  return getDb().insert(ocrResults).values(values).returning().get()
}

export function getLatestOcrResult(panelId: number): OcrResult | undefined {
  return getDb()
    .select()
    .from(ocrResults)
    .where(eq(ocrResults.panelId, panelId))
    .orderBy(desc(ocrResults.id))
    .limit(1)
    .get()
}

/** No asset to clean up first — ocr_results has no assetId column. */
export function deleteByPanel(panelId: number): void {
  getDb().delete(ocrResults).where(eq(ocrResults.panelId, panelId)).run()
}
