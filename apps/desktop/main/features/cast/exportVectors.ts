import fs from 'fs'
import path from 'path'
import { castConfig } from '~/core/config'
import { openChapter } from '~/shared/media/panelImage'
import { cropRaw } from '~/shared/media/rawImage'
import { expandBox } from '~/shared/media/panelGeometry'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import { embedFacesRaw } from './faceEmbedding'
import { l2Normalize, toBlob } from './faceVector'

/**
 * Dev tool: dumps a chapter's face vectors, at several crop margins, to a file
 * the offline evals read.
 *
 * ONNX here is built against Electron's ABI, so an eval script under plain node
 * cannot embed anything itself. One dump inside the app turns every later
 * experiment — reference selection, quality signals, margin sweeps — into a
 * pure-node script with no Electron, no GPU and no API cost.
 *
 * Writes UNNORMALIZED magnitudes alongside the unit vectors, because the norm
 * is one of the signals under test and `embedFaces` throws it away.
 */

/**
 * `panel_faces.x1..y2` is the DETECTOR box already expanded by
 * `castConfig.faceMargin` and clamped to the panel — the original is not
 * stored. To re-crop at margin `target`, expand the stored box by the ratio
 * between the two widths:
 *
 *   w_stored = w_detector * (1 + 2*current)
 *   w_target = w_detector * (1 + 2*target)
 *   so expanding the stored box by ((1+2*target)/(1+2*current) - 1) / 2 lands on it.
 *
 * Negative for a tighter crop, which `expandBox` handles.
 */
// Rows stored before the facebubble swap used 0.28 on the old detector's tight boxes: pass `current` explicitly for them.
export function relativeMargin(target: number, current = castConfig.faceMargin): number {
  return ((1 + 2 * target) / (1 + 2 * current) - 1) / 2
}

export interface ExportedFace {
  faceId: number
  panelIndex: number
  /** The stored (already margin-expanded) box, in panel-crop pixels. */
  box: [number, number, number, number]
  detectConf: number
  panelW: number
  panelH: number
  /**
   * The stored box touches a panel edge, so the detector's own box was clipped.
   * Both a caveat for the margin maths above and a quality signal in its own
   * right: a face running off the edge of the panel is a partial face.
   */
  truncated: boolean
  /** margin -> base64 float32 unit vector. */
  vectors: Record<string, string>
  /** margin -> L2 norm before normalizing. */
  norms: Record<string, number>
}

export interface VectorDump {
  series: string
  chapter: number
  chapterId: number
  embeddingModel: string
  storedMargin: number
  margins: number[]
  faces: ExportedFace[]
}

export async function exportChapterVectors(
  chapterId: number,
  margins: number[],
  embeddingModel: string,
): Promise<{ file: string; faces: number; margins: number[] }> {
  const chapterRow = chaptersRepo.getChapter(chapterId)
  if (!chapterRow) throw new Error(`No such chapter: ${chapterId}`)

  const panels = panelsRepo.listPanelsByChapter(chapterId)
  const facesByPanel = panelFacesRepo.listByPanelIds(panels.map((p) => p.id))
  const chapter = await openChapter(chapterId)
  if (!chapter) throw new Error(`Chapter ${chapterId} has no readable image`)

  const out: ExportedFace[] = []
  try {
    for (const panel of panels) {
      const rows = facesByPanel.get(panel.id) ?? []
      if (rows.length === 0) continue
      const image = chapter.crop(panel)
      if (!image) continue

      // One batched encode per panel per margin — the same reason
      // detectAndEmbedFaces batches: the graph's batch dimension is dynamic.
      const perMargin = new Map<number, (Float32Array | null)[]>()
      for (const margin of margins) {
        const crops = rows.map((face) => {
          const box = expandBox(
            { x1: face.x1, y1: face.y1, x2: face.x2, y2: face.y2 },
            relativeMargin(margin),
            image.width,
            image.height,
          )
          return cropRaw(image, {
            left: box.x1,
            top: box.y1,
            width: box.x2 - box.x1,
            height: box.y2 - box.y1,
          })
        })
        const encodable = crops
          .map((crop, i) => ({ crop, i }))
          .filter((c): c is { crop: NonNullable<typeof c.crop>; i: number } => c.crop !== null)
        const vectors = await embedFacesRaw(encodable.map((c) => c.crop))
        const slot: (Float32Array | null)[] = rows.map(() => null)
        encodable.forEach((c, n) => {
          slot[c.i] = vectors[n]
        })
        perMargin.set(margin, slot)
      }

      rows.forEach((face, i) => {
        const vectors: Record<string, string> = {}
        const norms: Record<string, number> = {}
        for (const margin of margins) {
          const raw = perMargin.get(margin)?.[i]
          if (!raw) continue
          let norm = 0
          for (const x of raw) norm += x * x
          norms[String(margin)] = Math.sqrt(norm)
          vectors[String(margin)] = toBlob(l2Normalize(raw)).toString('base64')
        }
        if (Object.keys(vectors).length === 0) return
        out.push({
          faceId: face.id,
          panelIndex: panel.panelIndex,
          box: [face.x1, face.y1, face.x2, face.y2],
          detectConf: face.detectConf,
          panelW: image.width,
          panelH: image.height,
          truncated:
            face.x1 <= 0 || face.y1 <= 0 || face.x2 >= image.width || face.y2 >= image.height,
          vectors,
          norms,
        })
      })
    }
  } finally {
    chapter.close()
  }

  const dump: VectorDump = {
    series: chapterRow.seriesSlug,
    chapter: chapterRow.chapterNumber,
    chapterId,
    embeddingModel,
    storedMargin: castConfig.faceMargin,
    margins,
    faces: out,
  }
  // cwd is the repo root under `pnpm dev`, which is the only place this runs.
  const file = path.join(process.cwd(), 'tools', 'evals', `${chapterRow.seriesSlug}-ch${chapterRow.chapterNumber}-vectors.json`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(dump))
  return { file, faces: out.length, margins }
}
