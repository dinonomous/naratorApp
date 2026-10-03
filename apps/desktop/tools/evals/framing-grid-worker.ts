/** One worker of framing-eval's grid search: scores its share of parameter combos over the shared grey pixels. */
import { parentPort, workerData } from 'node:worker_threads'
import { frame, type FramingConfig, type FrameBox } from '../../main/features/cast/framing'

export interface GridPanel {
  width: number
  height: number
  offset: number
  faces: FrameBox[]
  bubbles: FrameBox[]
  trim: [number, number, number, number]
}

export function iouFrames(a: readonly number[], b: readonly number[]): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0])
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
  if (w <= 0 || h <= 0) return 0
  const inter = w * h
  return inter / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter)
}

if (parentPort) {
  const { gray, panels, combos } = workerData as {
    gray: SharedArrayBuffer
    panels: GridPanel[]
    combos: { id: number; cfg: FramingConfig }[]
  }
  const pixels = new Uint8Array(gray)
  parentPort.postMessage(
    combos.map(({ id, cfg }) => {
      let sum = 0
      for (const p of panels) {
        const g = pixels.subarray(p.offset, p.offset + p.width * p.height)
        sum += iouFrames(frame({ width: p.width, height: p.height, gray: g, faces: p.faces, bubbles: p.bubbles }, cfg), p.trim)
      }
      return { id, mean: sum / panels.length }
    }),
  )
}
