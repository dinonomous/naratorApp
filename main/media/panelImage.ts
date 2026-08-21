import fsp from 'fs/promises'
import sharp from 'sharp'
import * as chaptersRepo from '../db/repository/chapters'
import { resolvePath, tmpFile } from '../storage'
import type { Panel } from '../db/schema'

/**
 * Panels have no stored image file — `panels.bbox*` + the chapter's raw image
 * are the source of truth, and the crop is cut live here. Every consumer
 * (vision OCR/LLM, video clips, thumbnail reference, the gallery over http)
 * goes through this, so a bbox edit is instantly reflected everywhere with no
 * re-crop/invalidate step, and one webtoon strip costs one file on disk
 * instead of one plus a PNG per panel.
 */
export async function panelCropBuffer(panel: Panel): Promise<Buffer | null> {
  const { bboxX1, bboxY1, bboxX2, bboxY2 } = panel
  if (bboxX1 === null || bboxY1 === null || bboxX2 === null || bboxY2 === null) return null

  const rawAssetId = chaptersRepo.getChapter(panel.chapterId)?.rawImageAssetId
  const rawPath = rawAssetId ? resolvePath(rawAssetId) : null
  if (!rawPath) return null

  // Clamp to the image: stored boxes come from YOLO/gap detection (and manual
  // edits) and can overshoot an edge by a pixel or two. PIL pads silently,
  // sharp's `.extract()` throws — same clamp the chunk stage used to do.
  const meta = await sharp(rawPath).metadata()
  const left = Math.max(0, bboxX1)
  const top = Math.max(0, bboxY1)
  const width = Math.min(meta.width ?? bboxX2, bboxX2) - left
  const height = Math.min(meta.height ?? bboxY2, bboxY2) - top
  if (width <= 0 || height <= 0) return null

  return sharp(rawPath).extract({ left, top, width, height }).png().toBuffer()
}

/**
 * Same crop as a scratch file, for the consumers that need a real path (the
 * OCR worker, ffmpeg). Scratch, not cache — the caller deletes it when done,
 * and `cleanupTmp()` catches whatever a crash leaves behind.
 */
export async function panelCropFile(panel: Panel): Promise<string | null> {
  const buf = await panelCropBuffer(panel)
  if (!buf) return null
  const path = tmpFile('.png')
  await fsp.writeFile(path, buf)
  return path
}
