import { eq, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { appSettings } from '../schema'

/**
 * Raw key/value access. Values are JSON text; shared/settings owns what the
 * keys mean and (de)serializes them — nothing else should read this table.
 */

export function getSetting(key: string): string | undefined {
  return getDb().select().from(appSettings).where(eq(appSettings.key, key)).get()?.value
}

export function setSetting(key: string, value: string): void {
  getDb()
    .insert(appSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: sql`(current_timestamp)` } })
    .run()
}

export function deleteSetting(key: string): void {
  getDb().delete(appSettings).where(eq(appSettings.key, key)).run()
}

/** The video watermark's row (features/video/watermarkRender.ts owns its shape). */
export const WATERMARK_SETTING_KEY = 'video.watermark'

/**
 * The watermark image's asset id, for the two readers that must agree on asset references: assetUsage (the
 * Assets page) and the orphan sweep. A JSON column, not an FK, so it is read here rather than joined.
 */
export function watermarkImageAssetId(): string | null {
  try {
    const id = JSON.parse(getSetting(WATERMARK_SETTING_KEY) ?? '{}')?.imageAssetId
    return typeof id === 'string' && id ? id : null
  } catch {
    return null
  }
}
