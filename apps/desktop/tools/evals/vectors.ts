/**
 * Loader for the vector dump `characters.exportVectors` writes, joined to the
 * hand labels. Every offline identification experiment starts here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { labelFileFor, type FaceLabel } from './export-labels'

export interface DumpedFace {
  faceId: number
  panelIndex: number
  box: [number, number, number, number]
  detectConf: number
  panelW: number
  panelH: number
  truncated: boolean
  vectors: Record<string, string>
  norms: Record<string, number>
}

export interface EvalFace {
  faceId: number
  panelIndex: number
  box: [number, number, number, number]
  detectConf: number
  truncated: boolean
  /** Box area in panel pixels — resolution, before upscaling to 224. */
  area: number
  /** Longer side over shorter; extreme values mean a clipped or odd crop. */
  aspect: number
  norms: Record<string, number>
  vector: (margin: number) => Float32Array
  /** Mean of the unit vectors across every exported margin, renormalized. */
  multiCrop: () => Float32Array
  /**
   * The hand label: a character name, or `null` for a face the user marked as
   * scenery — the ones that MUST stay unnamed. `undefined` = never labelled,
   * excluded from scoring entirely.
   */
  label: string | null | undefined
}

function decode(b64: string): Float32Array {
  const buf = Buffer.from(b64, 'base64')
  const copy = Buffer.from(buf)
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4)
}

function normalize(v: Float32Array): Float32Array {
  let n = 0
  for (const x of v) n += x * x
  n = Math.sqrt(n) || 1
  return v.map((x) => x / n)
}

export function loadEvalFaces(series: string, chapter: number): { faces: EvalFace[]; margins: number[] } {
  const dumpFile = path.join(process.cwd(), 'tools', 'evals', `${series}-ch${chapter}-vectors.json`)
  if (!fs.existsSync(dumpFile)) {
    throw new Error(
      `No vector dump at ${dumpFile}.\n` +
        `Run it from the app:  window.trpc.characters.groups.exportVectors.mutate({ chapterId })`,
    )
  }
  const dump: { margins: number[]; faces: DumpedFace[] } = JSON.parse(fs.readFileSync(dumpFile, 'utf8'))

  const labelFile = labelFileFor(series, chapter)
  const byBox = new Map<string, string | null>()
  if (fs.existsSync(labelFile)) {
    const saved: { labels: FaceLabel[] } = JSON.parse(fs.readFileSync(labelFile, 'utf8'))
    for (const l of saved.labels) byBox.set(`${l.panelIndex}:${l.box.join(',')}`, l.label)
  }

  const faces = dump.faces.map((f): EvalFace => {
    const [x1, y1, x2, y2] = f.box
    const w = Math.max(1, x2 - x1)
    const h = Math.max(1, y2 - y1)
    const cache = new Map<string, Float32Array>()
    return {
      faceId: f.faceId,
      panelIndex: f.panelIndex,
      box: f.box,
      detectConf: f.detectConf,
      truncated: f.truncated,
      area: w * h,
      aspect: Math.max(w, h) / Math.min(w, h),
      norms: f.norms,
      vector: (margin) => {
        const key = String(margin)
        if (!cache.has(key)) {
          const b64 = f.vectors[key]
          if (!b64) throw new Error(`face ${f.faceId} has no vector at margin ${margin}`)
          cache.set(key, decode(b64))
        }
        return cache.get(key)!
      },
      multiCrop: () => {
        if (cache.has('multi')) return cache.get('multi')!
        const keys = Object.keys(f.vectors)
        const sum = new Float32Array(decode(f.vectors[keys[0]]).length)
        for (const k of keys) {
          const v = decode(f.vectors[k])
          for (let i = 0; i < sum.length; i++) sum[i] += v[i] / keys.length
        }
        const out = normalize(sum)
        cache.set('multi', out)
        return out
      },
      label: byBox.get(`${f.panelIndex}:${f.box.join(',')}`),
    }
  })

  return { faces, margins: dump.margins }
}
