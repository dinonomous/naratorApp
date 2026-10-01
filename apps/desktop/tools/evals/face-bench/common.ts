/**
 * Shared shapes for the face bench: the frozen snapshot of every face the
 * encoders are compared on, and where its files live.
 *
 * Why a bench at all: every earlier encoder comparison (ccip-eval, the CLIP
 * threshold sweeps) ran on whatever labels existed at the time, against the
 * rule that was shipping at the time. Both have moved. This freezes one set of
 * HUMAN-VERIFIED faces — chosen without looking at any encoder's scores, so no
 * encoder is favoured by how the set was picked — and scores every encoder by
 * running the app's own naming flow over it (see run.ts).
 */
import path from 'node:path'

export const OUT_DIR = path.join('tools', 'eval-out', 'face-bench')
export const CROPS_DIR = path.join(OUT_DIR, 'crops')
export const BENCH_FILE = path.join('tools', 'evals', 'face-bench', 'bench.json')

/** A face in the snapshot. `key` is stable across castId re-runs (no row id). */
export interface UniverseFace {
  key: string
  series: string
  chapter: number
  panel: number
  /** Margin-expanded box in the panel crop's pixel space — exactly what castId stored and encoded. */
  box: [number, number, number, number]
  /** Canonical cast name the DB gave this face at snapshot time, or null. Pool label for faces outside the bench. */
  dbName: string | null
  /** In a group a person or the resolver marked ignored at snapshot time. */
  ignored: boolean
  /** File under CROPS_DIR: the exact pixels castId encoded. */
  crop: string
  tags: FaceTags
}

export interface FaceTags {
  /** Shorter side of the box, panel pixels. */
  minSide: number
  /** Box touches the panel edge: part of the face is outside the panel. */
  truncated: boolean
  /** Faces detected in the same panel (this one included). */
  facesInPanel: number
  /** Mean luminance 0-255 of the crop. */
  luma: number
  /** Mean HSV saturation 0-1 — near 0 is a greyscale panel (flashbacks, inserts). */
  sat: number
}

/** A reference crop as castId's gallery sees it. */
export interface UniverseRef {
  key: string
  series: string
  member: string
  /**
   * Chapter the reference was cut from (0 = unrecorded). A chapter's references
   * only exist AFTER it is resolved, so they are kept out of the gallery when
   * that chapter is the one being identified — otherwise a test face can meet
   * its own crop as a reference.
   */
  chapter: number
  crop: string
}

/** What a reviewed face is supposed to come back as. */
export type BenchLabel =
  | string // a cast member's canonical name
  | '__new__' // a real character who is not enrolled — must come back unnamed
  | '__extra__' // background figure, crowd, not cast — must come back unnamed
  | '__nonface__' // detector false positive — must come back unnamed

export const UNKNOWN_LABELS = new Set(['__new__', '__extra__', '__nonface__'])

export interface BenchFace {
  key: string
  label: BenchLabel
  /** Profile, back of head, looking down — set by the reviewer. */
  hardAngle: boolean
  /** Hand, hair, bubble or another face over it — set by the reviewer. */
  occluded: boolean
  /** Thresholds are tuned per encoder on `dev` and reported on `test`. Split by chapter. */
  split: 'dev' | 'test'
}

export interface BenchFile {
  version: 1
  created: string
  /** Every embedded face and reference per series: the pool and the chapters the flow runs over. */
  faces: UniverseFace[]
  refs: UniverseRef[]
  members: Record<string, string[]>
  /** The verified subset that is scored. */
  bench: BenchFace[]
}

export function cropFile(key: string): string {
  return key.replace(/[/,:]/g, '_') + '.png'
}

export const VECTORS_DIR = path.join(OUT_DIR, 'vectors')

/** One encoder's vectors for every face and reference in the snapshot, keyed like the bench. */
export interface VectorFile {
  encoder: string
  dim: number
  keys: string[]
  /** Float32LE, keys.length * dim, base64. Unnormalized — the flow normalizes as production does. */
  data: string
}

export function readVectors(file: string): Map<string, Float32Array> {
  const v = JSON.parse(require('node:fs').readFileSync(file, 'utf8')) as VectorFile
  const buf = Buffer.from(v.data, 'base64')
  const all = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4)
  return new Map(v.keys.map((k, i) => [k, all.slice(i * v.dim, (i + 1) * v.dim)]))
}

export function writeVectors(file: string, encoder: string, vectors: Map<string, Float32Array>): void {
  const keys = [...vectors.keys()]
  const dim = vectors.get(keys[0])!.length
  const all = new Float32Array(keys.length * dim)
  keys.forEach((k, i) => all.set(vectors.get(k)!, i * dim))
  const out: VectorFile = { encoder, dim, keys, data: Buffer.from(all.buffer).toString('base64') }
  require('node:fs').mkdirSync(require('node:path').dirname(file), { recursive: true })
  require('node:fs').writeFileSync(file, JSON.stringify(out))
}

/**
 * Dev/test by CHAPTER, alternating in chapter order, so both halves span the
 * art drift and a test face never shares a scene with the faces its encoder's
 * thresholds were tuned on. Morgana — one chapter, the cold-start case — is
 * test only.
 */
export function splitter(faces: UniverseFace[]): (key: string) => 'dev' | 'test' {
  const chapters = [...new Set(faces.filter((f) => f.series === 'the-mafia-nanny-legacy').map((f) => f.chapter))].sort(
    (a, b) => a - b,
  )
  return (key) => {
    const [series, chapter] = key.split('/')
    if (series !== 'the-mafia-nanny-legacy') return 'test'
    return chapters.indexOf(Number(chapter)) % 2 === 0 ? 'dev' : 'test'
  }
}
