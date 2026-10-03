import type { ScoredBox } from '../shared/media/panelGeometry'

/**
 * Pure decode of the facebubble RF-DETR head. A mirror of the `rfdetr` branch of
 * `Student.predict` (tools/training/facebubble/src/evaluate.py): no NMS (DETR
 * heads are set-based) and no clamp, so a box may poke past the panel edge.
 * Thresholds are a parameter so this never reads core/config.ts (a worker imports it).
 */
export const FACEBUBBLE_CLASSES = ['face', 'bubble', 'text_free'] as const
export type FacebubbleClass = (typeof FACEBUBBLE_CLASSES)[number]
export type FacebubbleDetections = Record<FacebubbleClass, ScoredBox[]>

interface Tensor {
  data: ArrayLike<number>
  dims: readonly number[]
}

/** `dets` [1,Q,4] cxcywh normalized; `labels` [1,Q,nc+1] logits, the last column being background. */
export function decodeRfDetr(
  out: { dets: Tensor; labels: Tensor },
  width: number,
  height: number,
  thresholds: Record<FacebubbleClass, number>,
): FacebubbleDetections {
  const res: FacebubbleDetections = { face: [], bubble: [], text_free: [] }
  const Q = out.dets.dims[1]
  const stride = out.labels.dims[2]
  for (let q = 0; q < Q; q++) {
    const [cx, cy, w, h] = [0, 1, 2, 3].map((k) => out.dets.data[q * 4 + k])
    FACEBUBBLE_CLASSES.forEach((cls, c) => {
      const conf = 1 / (1 + Math.exp(-out.labels.data[q * stride + c]))
      if (conf >= thresholds[cls]) {
        res[cls].push({ x1: (cx - w / 2) * width, y1: (cy - h / 2) * height, x2: (cx + w / 2) * width, y2: (cy + h / 2) * height, conf })
      }
    })
  }
  return res
}
