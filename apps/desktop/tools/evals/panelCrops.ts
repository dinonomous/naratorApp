/**
 * Shared by facebubble-eval and framing-eval: the dev DB's panels cut from their chapter strip under plain
 * node, and facebubble detections cached on disk so a rerun skips inference.
 */
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import type { RawImage } from '../../main/shared/media/rawImage'
import type { ChapterImageSource } from '../../main/shared/media/chapterImage'
import { openStoredChapter } from './chapterSources'
import { runFacebubble } from '../../main/ml/facebubble'
import type { FacebubbleDetections } from '../../main/ml/rfdetrDecode'

const OUT = path.join('tools', 'evals', 'out')

export interface PanelRow {
  id: number
  panelIndex: number
  /** Chapter-strip window, panel-crop origin. */
  bbox: [number, number, number, number]
  trim: [number, number, number, number] | null
  sourceRevision?: string
}

export function panelsOf(db: Database.Database, chapterId: number): PanelRow[] {
  const rows = db
    .prepare(
      'SELECT id, panel_index AS panelIndex, bbox_x1 a, bbox_y1 b, bbox_x2 c, bbox_y2 d, trim_bbox AS trim FROM panels WHERE chapter_id = ? AND bbox_x1 IS NOT NULL ORDER BY panel_index',
    )
    .all(chapterId) as { id: number; panelIndex: number; a: number; b: number; c: number; d: number; trim: string | null }[]
  return rows.map((r) => ({ id: r.id, panelIndex: r.panelIndex, bbox: [r.a, r.b, r.c, r.d], trim: r.trim ? JSON.parse(r.trim) : null }))
}

/** Lightweight reader; decoded strips are cached within the shared byte budget. */
export const loadStrip = openStoredChapter

/**
 * Mirrors panelImage.ts cropWindow (unframed): bbox clamped to the strip. Not imported: panelImage pulls in
 * the DB/storage layer, which needs electron.
 */
export function cropPanel(strip: ChapterImageSource, [x1, y1, x2, y2]: PanelRow['bbox']): Promise<RawImage | null> {
  return strip.readRegion({ left: x1, top: y1, width: x2 - x1, height: y2 - y1 })
}

export async function cropPanels(source: ChapterImageSource, rows: PanelRow[], trimmedOnly = false) {
  const crops: Array<{ row: PanelRow; image: RawImage }> = []
  for (const row of rows) {
    if (trimmedOnly && !row.trim) continue
    const image = await cropPanel(source, row.bbox)
    if (image) crops.push({ row: { ...row, sourceRevision: source.revision }, image })
  }
  return crops
}

export function openDb(): Database.Database {
  const copy = process.argv[2]
  if (!copy || !fs.existsSync(copy)) throw new Error('usage: <script> /path/to/COPY-of-app.db  (never the live file)')
  return new Database(copy, { readonly: true })
}

export function openFacebubble(): Promise<InferenceSession> {
  return InferenceSession.create(path.join('resources', 'models', 'facebubble.onnx'), { executionProviders: ['cpu'] })
}

const CACHE = path.join(OUT, 'framing-dets.json')
type Cache = { thresholds: Record<string, number>; dets: Record<string, FacebubbleDetections> }

/** panel id + bbox -> raw (unexpanded) detections at these thresholds. A different threshold set drops the cache. */
export async function detectCached(
  panels: { row: PanelRow; image: RawImage }[],
  thresholds: Record<'face' | 'bubble' | 'text_free', number>,
  size: number,
): Promise<Map<number, FacebubbleDetections>> {
  let cache: Cache = { thresholds, dets: {} }
  if (fs.existsSync(CACHE)) {
    const saved: Cache = JSON.parse(fs.readFileSync(CACHE, 'utf8'))
    if (JSON.stringify(saved.thresholds) === JSON.stringify(thresholds)) cache = saved
  }
  const key = (r: PanelRow) => `${r.id}:${r.sourceRevision ?? 'legacy'}:${r.bbox.join(',')}`
  const todo = panels.filter((p) => !cache.dets[key(p.row)])
  let session: InferenceSession | undefined
  const t0 = Date.now()
  for (const [i, { row, image }] of todo.entries()) {
    session ??= await openFacebubble()
    cache.dets[key(row)] = await runFacebubble(session as never, (d, dims) => new Tensor('float32', d, dims), image, size, thresholds)
    if ((i + 1) % 40 === 0 || i === todo.length - 1) {
      fs.mkdirSync(OUT, { recursive: true })
      fs.writeFileSync(CACHE, JSON.stringify(cache))
      console.log(`  detected ${i + 1}/${todo.length} panels (${((Date.now() - t0) / 1000).toFixed(0)}s)`)
    }
  }
  return new Map(panels.map((p) => [p.row.id, cache.dets[key(p.row)]]))
}
