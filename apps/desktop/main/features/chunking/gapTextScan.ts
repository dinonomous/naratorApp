import { getCleaningPool, runGpuInference } from '~/ml/workerPool'
import type { OcrLine } from '~/ml/ocrDecode'
import type { ChapterImageSource } from '~/shared/media/chapterImage'
import type { Box } from '~/shared/media/panelGeometry'
import { cleanGapLines, uncoveredBands, type GapLine } from './gapText'

/**
 * OCR the strips between detected panels. Lines found there become text-only panels (chunk.ts writes them to
 * `panels`); failure to load the OCR models is non-fatal, so a chunk still succeeds without the extra text panels.
 */
export async function scanGapText(
  source: ChapterImageSource,
  panels: readonly Box[],
  signal?: AbortSignal,
  onProgress?: (current: number, total: number, message?: string) => void,
): Promise<Box[]> {
  const bands = uncoveredBands(panels, source.width, source.height)
  if (bands.length === 0) return []
  const lines: GapLine[] = []
  try {
    for (const [i, band] of bands.entries()) {
      signal?.throwIfAborted()
      const image = await source.readRegion({ left: band.left, top: band.top, width: band.width, height: band.height }, signal)
      if (!image) continue
      const found = await runGpuInference<OcrLine[]>(getCleaningPool(), { read: true, image }, signal)
      for (const line of found) {
        lines.push({
          box: {
            x1: line.box.x1 + band.left,
            y1: line.box.y1 + band.top,
            x2: line.box.x2 + band.left,
            y2: line.box.y2 + band.top,
          },
          text: line.text,
          confidence: line.confidence,
        })
      }
      onProgress?.(i + 1, bands.length, `reading text between panels ${i + 1}/${bands.length}`)
    }
  } catch (err) {
    if (signal?.aborted) throw err
    console.warn(`[chunk] between-panel text OCR skipped: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
  return cleanGapLines(lines, source.width, source.height)
}
