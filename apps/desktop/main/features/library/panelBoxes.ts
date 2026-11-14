// Relative, not `~/`: tools/checks/panelBoxes.check.ts loads this file under plain node, with no alias.
import { getDb } from '../../shared/db/connection'
import * as panelsRepo from '../../shared/db/repository/panels'
import * as panelFacesRepo from '../../shared/db/repository/panelFaces'
import * as panelBubblesRepo from '../../shared/db/repository/panelBubbles'
import * as speakerLabelsRepo from '../../shared/db/repository/speakerLabels'
import * as textLabelsRepo from '../../shared/db/repository/textLabels'
import { MIN_BOX_SIZE, moveCropBox, type Box } from '../../shared/media/panelGeometry'
import { parseTrimBbox } from '../../shared/media/panelImage'

/**
 * Moves or resizes panel boxes, all of them or none. The box IS the panel, so nothing is re-cropped. What described
 * the old pixels goes: detected faces, bubbles and the auto frame (the caller re-runs the frame model; castId
 * re-detects the rest). What a person made is moved with the crop instead: the hand frame and the hand labels.
 * Boxes are rounded and validated by the caller. Returns the ids whose box actually changed.
 */
export function movePanelBoxes(chapterId: number, edits: { panelId: number; box: Box }[]): number[] {
  return getDb().transaction(() => edits.flatMap(({ panelId, box }) => (movePanelBox(chapterId, panelId, box) ? [panelId] : [])))
}

function movePanelBox(chapterId: number, panelId: number, to: Box): boolean {
  const panel = panelsRepo.getPanel(panelId)
  if (!panel || panel.chapterId !== chapterId) throw new Error(`Panel ${panelId} is not in chapter ${chapterId}`)
  const from = { x1: panel.bboxX1 ?? 0, y1: panel.bboxY1 ?? 0, x2: panel.bboxX2 ?? 0, y2: panel.bboxY2 ?? 0 }
  if (from.x1 === to.x1 && from.y1 === to.y1 && from.x2 === to.x2 && from.y2 === to.y2) return false

  panelBubblesRepo.clearForPanel(panelId)
  panelFacesRepo.deleteByPanel(panelId)
  keepHandLabels(panelId, from, to)
  const trim = parseTrimBbox(panel.trimBbox)
  if (trim) {
    const moved = moveCropBox({ x1: trim[0], y1: trim[1], x2: trim[2], y2: trim[3] }, from, to, 0)
    const kept = moved && moved.x2 - moved.x1 >= MIN_BOX_SIZE && moved.y2 - moved.y1 >= MIN_BOX_SIZE
    panelsRepo.updatePanelTrimBbox(panelId, kept ? JSON.stringify([moved.x1, moved.y1, moved.x2, moved.y2]) : null)
  }
  panelsRepo.updatePanelBbox(panelId, { bboxX1: to.x1, bboxY1: to.y1, bboxX2: to.x2, bboxY2: to.y2 })
  return true
}

/**
 * Hand labels are training data, so a box fix keeps them on the same pixels. Speaker labels: one row per bubble, so
 * a grown crop only adds unlabelled bubbles; a label goes when half its bubble or face leaves the crop. Text review:
 * it promises the panel's FULL text set, so it survives only a crop that stays inside the old one.
 */
function keepHandLabels(panelId: number, from: Box, to: Box): void {
  const speakers = (speakerLabelsRepo.listByPanelIds([panelId]).get(panelId) ?? []).flatMap(({ id: _id, panelId: _p, ...l }) => {
    const b = moveCropBox({ x1: l.bx1, y1: l.by1, x2: l.bx2, y2: l.by2 }, from, to, 0.5)
    const f = l.fx1 === null ? null : moveCropBox({ x1: l.fx1, y1: l.fy1!, x2: l.fx2!, y2: l.fy2! }, from, to, 0.5)
    if (!b || (l.fx1 !== null && !f)) return []
    return [{ ...l, bx1: b.x1, by1: b.y1, bx2: b.x2, by2: b.y2, ...(f && { fx1: f.x1, fy1: f.y1, fx2: f.x2, fy2: f.y2 }) }]
  })
  speakerLabelsRepo.replaceForPanel(panelId, speakers)

  const review = textLabelsRepo.listByPanelIds([panelId]).get(panelId)
  const within = to.x1 >= from.x1 && to.y1 >= from.y1 && to.x2 <= from.x2 && to.y2 <= from.y2
  if (review && within)
    textLabelsRepo.replaceForPanel(
      panelId,
      review.textOnly,
      review.boxes.flatMap((b) => moveCropBox(b, from, to, 0.5) ?? []),
    )
  else textLabelsRepo.clearForPanel(panelId)
}
