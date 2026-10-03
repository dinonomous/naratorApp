/**
 * Shared by facebubble-eval and framing-eval: the dev DB's panels cut from their chapter strip under plain
 * node, and facebubble detections cached on disk so a rerun skips inference.
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import Database from 'better-sqlite3'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import { cropRaw, decodeImage, type RawImage } from '../../main/shared/media/rawImage'
import { runFacebubble } from '../../main/ml/facebubble'
import type { FacebubbleDetections } from '../../main/ml/rfdetrDecode'

const userData = path.join(os.homedir(), '.config', 'my-nextron-app (development)')
const OUT = path.join('tools', 'evals', 'out')

export interface PanelRow {
  id: number
  panelIndex: number
  /** Chapter-strip window, panel-crop origin. */
  bbox: [number, number, number, number]
  trim: [number, number, number, number] | null
}

export function panelsOf(db: Database.Database, chapterId: number): PanelRow[] {
  const rows = db
    .prepare(
      'SELECT id, panel_index AS panelIndex, bbox_x1 a, bbox_y1 b, bbox_x2 c, bbox_y2 d, trim_bbox AS trim FROM panels WHERE chapter_id = ? AND bbox_x1 IS NOT NULL ORDER BY panel_index',
    )
    .all(chapterId) as { id: number; panelIndex: number; a: number; b: number; c: number; d: number; trim: string | null }[]
  return rows.map((r) => ({ id: r.id, panelIndex: r.panelIndex, bbox: [r.a, r.b, r.c, r.d], trim: r.trim ? JSON.parse(r.trim) : null }))
}

/** The chapter strip decoded once (a webtoon strip is one tall PNG; per-panel decodes cost seconds each). */
export async function loadStrip(db: Database.Database, chapterId: number): Promise<RawImage> {
  const row = db
    .prepare('SELECT a.rel_path p FROM chapters c JOIN assets a ON a.id = c.raw_image_asset_id WHERE c.id = ?')
    .get(chapterId) as { p: string } | undefined
  if (!row) throw new Error(`chapter ${chapterId} has no raw image`)
  return decodeImage(path.join(userData, 'storage', row.p))
}

/**
 * Mirrors panelImage.ts cropWindow (unframed): bbox clamped to the strip. Not imported: panelImage pulls in
 * the DB/storage layer, which needs electron.
 */
export function cropPanel(strip: RawImage, [x1, y1, x2, y2]: PanelRow['bbox']): RawImage | null {
  const left = Math.max(0, x1)
  const top = Math.max(0, y1)
  return cropRaw(strip, { left, top, width: Math.min(strip.width, x2) - left, height: Math.min(strip.height, y2) - top })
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
  const key = (r: PanelRow) => `${r.id}:${r.bbox.join(',')}`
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
