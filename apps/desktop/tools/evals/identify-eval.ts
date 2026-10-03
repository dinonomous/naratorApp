/**
 * Does identification name the right person AND refuse to name strangers?
 *
 *   pnpm eval:identify [series] [chapter]
 *
 * The question the old rank-1 eval could not ask. It scored named faces only,
 * among four identities, so there was no way to be wrong and every strategy
 * returned 1.000. The expensive failure in this system is the opposite one: a
 * face nobody has ever enrolled being handed the nearest available name. That
 * is why `triageFace` defers most faces on purpose, and it is why a CCIP trial
 * was abandoned — the gains were real but unknowns got claimed.
 *
 * So both sides are scored, from the same hand labels:
 *   - named faces      -> must get THEIR name
 *   - scenery faces    -> must get NO name
 *
 * Leave-one-out: a held-out face is never among the references that built the
 * centroid it is matched against.
 */
import {
  admissibleRefs,
  centroidOf,
  centreVector,
  cosineSim,
  matchAgainstGallery,
  meanVector,
  pickReferenceFaces,
} from '../../main/features/cast/faceVector'
import { medoidOf } from '../../main/features/cast/faceGroups'
import { loadEvalFaces, type EvalFace } from './vectors'

/** How a face is embedded — a single crop margin, or the average of all of them. */
type Encoding = { name: string; of: (f: EvalFace) => Float32Array }

/** How an identity's references are chosen from its labelled faces. */
type Selector = (pool: EvalFace[], k: number, mean: Float32Array, encode: Encoding, rivals: EvalFace[][]) => EvalFace[]

export interface Operating {
  minGap: number
  existingMinScore: number
  newMaxScore: number
}

export interface Result {
  knownCorrect: number
  knownWrong: number
  knownDeferred: number
  unknownRejected: number
  unknownClaimed: number
  knowns: number
  unknowns: number
}

const pct = (n: number, d: number) => (d ? ((n / d) * 100).toFixed(1).padStart(5) : '  n/a')

/**
 * One face against a gallery built from everyone else.
 *
 * Mirrors production exactly: `matchAgainstGallery` ranks centroids and
 * `triageFace` turns the score/gap into existing / new / defer. "Named" means
 * triage said `existing`; anything else leaves the face unnamed.
 */
function judge(
  held: EvalFace,
  references: Map<string, EvalFace[]>,
  encode: Encoding,
  op: Operating,
): { name: string | null; deferred: boolean } {
  const refVectors = [...references.values()].flat().map(encode.of)
  if (refVectors.length === 0) return { name: null, deferred: true }
  const mean = meanVector(refVectors)

  const entries = [...references.entries()]
    .filter(([, refs]) => refs.length > 0)
    .map(([name, refs]) => ({ name, centroid: centroidOf(refs.map(encode.of), mean) }))
  if (entries.length < 2) return { name: null, deferred: true }

  const m = matchAgainstGallery(encode.of(held), entries, mean, op.minGap)
  const verdict = triageFaceAt(m.score, m.gap, op)
  return { name: verdict === 'existing' ? m.best : null, deferred: verdict === 'defer' }
}

/** `triageFace` with its constants injected, so the sweep can move them. */
function triageFaceAt(score: number, gap: number, op: Operating): 'existing' | 'new' | 'defer' {
  if (gap >= op.minGap && score >= op.existingMinScore) return 'existing'
  if (score < op.newMaxScore) return 'new'
  return 'defer'
}

export function evaluate(faces: EvalFace[], select: Selector, k: number, encode: Encoding, op: Operating): Result {
  const byName = new Map<string, EvalFace[]>()
  for (const f of faces) {
    if (!f.label) continue
    if (!byName.has(f.label)) byName.set(f.label, [])
    byName.get(f.label)!.push(f)
  }

  const r: Result = {
    knownCorrect: 0,
    knownWrong: 0,
    knownDeferred: 0,
    unknownRejected: 0,
    unknownClaimed: 0,
    knowns: 0,
    unknowns: 0,
  }

  const buildRefs = (exclude?: EvalFace) => {
    const frame = meanVector(faces.filter((f) => f.label !== undefined).map(encode.of))
    const refs = new Map<string, EvalFace[]>()
    for (const [name, pool] of byName) {
      const candidates = exclude ? pool.filter((f) => f.faceId !== exclude.faceId) : pool
      if (candidates.length === 0) continue
      const rivals = [...byName.entries()].filter(([n]) => n !== name).map(([, p]) => p)
      refs.set(name, select(candidates, k, frame, encode, rivals))
    }
    return refs
  }

  for (const held of faces) {
    if (held.label === undefined) continue

    if (held.label === null) {
      // Scenery. Never in any reference set, so the gallery is built whole.
      r.unknowns++
      const { name } = judge(held, buildRefs(), encode, op)
      if (name) r.unknownClaimed++
      else r.unknownRejected++
      continue
    }

    r.knowns++
    const { name, deferred } = judge(held, buildRefs(held), encode, op)
    if (name === held.label) r.knownCorrect++
    else if (name) r.knownWrong++
    else if (deferred) r.knownDeferred++
    else r.knownDeferred++
  }

  return r
}

// --- selectors ---------------------------------------------------------------

/** What ships today: absolute coherence gate, then one face per panel, biggest first. */
export const currentSelector: Selector = (pool, k, mean, encode) => {
  const REF_MIN_SIM = 0.62
  const rep = medoidOf(pool, encode.of, mean)
  const repC = centreVector(encode.of(rep), mean)
  const kept = pool.filter((f) => cosineSim(repC, centreVector(encode.of(f), mean)) >= REF_MIN_SIM)
  const usable = kept.length > 0 ? kept : [rep]
  const seen = new Set<number>()
  const picked: EvalFace[] = []
  for (const f of [...usable].sort((a, b) => b.area - a.area)) {
    if (seen.has(f.panelIndex)) continue
    seen.add(f.panelIndex)
    picked.push(f)
    if (picked.length >= k) break
  }
  return picked
}

/** The proposal: relative admission, then farthest-point spread. */
export const proposedSelector: Selector = (pool, k, mean, encode, rivals) => {
  const own = centroidOf(pool.map(encode.of), mean)
  const rivalCentroids = rivals.filter((r) => r.length > 0).map((r) => centroidOf(r.map(encode.of), mean))
  const admitted = admissibleRefs(pool, encode.of, own, rivalCentroids, mean)
  const usable = admitted.length > 0 ? admitted : pool
  return pickReferenceFaces(
    usable,
    (f) => ({ panelId: f.panelIndex, x1: f.box[0], y1: f.box[1], x2: f.box[2], y2: f.box[3] }),
    encode.of,
    mean,
    k,
  )
}

/** Relative admission but the OLD size-ranked pick — isolates the two changes. */
export const admitOnlySelector: Selector = (pool, k, mean, encode, rivals) => {
  const own = centroidOf(pool.map(encode.of), mean)
  const rivalCentroids = rivals.filter((r) => r.length > 0).map((r) => centroidOf(r.map(encode.of), mean))
  const admitted = admissibleRefs(pool, encode.of, own, rivalCentroids, mean)
  const usable = admitted.length > 0 ? admitted : pool
  const seen = new Set<number>()
  const picked: EvalFace[] = []
  for (const f of [...usable].sort((a, b) => b.area - a.area)) {
    if (seen.has(f.panelIndex)) continue
    seen.add(f.panelIndex)
    picked.push(f)
    if (picked.length >= k) break
  }
  return picked
}

/**
 * Step 2: does any cheap stored signal, used as a FILTER before selection,
 * beat the proposed selector on its own? A signal that does not pay is noise.
 */
export function filteredSelector(keep: (f: EvalFace, pool: EvalFace[]) => boolean): Selector {
  return (pool, k, mean, encode, rivals) => {
    const kept = pool.filter((f) => keep(f, pool))
    return proposedSelector(kept.length >= Math.min(k, pool.length) ? kept : pool, k, mean, encode, rivals)
  }
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0

export function printResult(label: string, r: Result): void {
  console.log(
    `${label.padEnd(26)} ${pct(r.knownCorrect, r.knowns)}% ${pct(r.knownWrong, r.knowns)}% ` +
      `${pct(r.knownDeferred, r.knowns)}% ${pct(r.unknownRejected, r.unknowns)}% ${pct(r.unknownClaimed, r.unknowns)}%`,
  )
}

export const HEADER = '                           known✓  known✗  defer  unk-rej  unk-CLAIM'

if (require.main === module) {
  const series = process.argv[2] ?? 'morgana-and-oz'
  const chapter = Number(process.argv[3] ?? 1)
  const { faces, margins } = loadEvalFaces(series, chapter)

  const labelled = faces.filter((f) => f.label !== undefined)
  const knowns = labelled.filter((f) => f.label)
  console.log(
    `${faces.length} faces exported, ${labelled.length} hand-labelled ` +
      `(${knowns.length} named / ${labelled.length - knowns.length} scenery), margins ${margins.join(', ')}\n`,
  )

  const base: Operating = { minGap: 0.15, existingMinScore: 0.48, newMaxScore: 0.28 }
  const encode: Encoding = { name: 'stored margin', of: (f) => f.vector(0.28) }

  // How much choice does each gate leave? A gate that cuts the pool to <= k
  // makes every selection strategy identical and the comparison vacuous.
  {
    const byName = new Map<string, EvalFace[]>()
    for (const f of faces) {
      if (!f.label) continue
      if (!byName.has(f.label)) byName.set(f.label, [])
      byName.get(f.label)!.push(f)
    }
    const frame = meanVector(faces.filter((f) => f.label !== undefined).map(encode.of))
    console.log('reference admission — how many faces survive each gate')
    for (const [name, pool] of byName) {
      // Replicate production exactly: coherentRefs compared each face to the
      // MEDOID FACE's vector, not to the centroid. Comparing to the centroid
      // gives systematically higher similarities and a different answer.
      const medoid = centreVector(encode.of(medoidOf(pool, encode.of, frame)), frame)
      const absolute = pool.filter((f) => cosineSim(medoid, centreVector(encode.of(f), frame)) >= 0.62).length
      const rivals = [...byName.entries()].filter(([n]) => n !== name).map(([, p]) => p)
      const relative = proposedSelector(pool, 999, frame, encode, rivals).length
      console.log(
        `  ${name.padEnd(10)} absolute(0.62) ${String(absolute).padStart(2)}/${String(pool.length).padStart(2)}` +
          `   relative ${String(relative).padStart(2)}/${String(pool.length).padStart(2)}`,
      )
    }
    console.log()
  }

  console.log('BASELINE — what ships today, at the shipped thresholds')
  console.log(HEADER)
  printResult('current', evaluate(faces, currentSelector, 4, encode, base))
  printResult('+ relative admission', evaluate(faces, admitOnlySelector, 4, encode, base))
  printResult('+ spread (proposed)', evaluate(faces, proposedSelector, 4, encode, base))

  console.log('\ncrop margin x selector, at the shipped thresholds')
  console.log(HEADER)
  for (const margin of margins) {
    const enc: Encoding = { name: String(margin), of: (f) => f.vector(margin) }
    printResult(`margin ${margin} current`, evaluate(faces, currentSelector, 4, enc, base))
    printResult(`margin ${margin} proposed`, evaluate(faces, proposedSelector, 4, enc, base))
  }
  printResult('multi-crop proposed', evaluate(faces, proposedSelector, 4, { name: 'multi', of: (f) => f.multiCrop() }, base))

  console.log('\nquality signals as a pre-filter (proposed, stored margin)')
  console.log(HEADER)
  const signals: [string, (f: EvalFace, pool: EvalFace[]) => boolean][] = [
    ['area >= median', (f, pool) => f.area >= median(pool.map((p) => p.area))],
    ['not truncated', (f) => !f.truncated],
    ['detectConf >= median', (f, pool) => f.detectConf >= median(pool.map((p) => p.detectConf))],
    ['norm >= median', (f, pool) => (f.norms['0.28'] ?? 0) >= median(pool.map((p) => p.norms['0.28'] ?? 0))],
    ['aspect <= 1.6', (f) => f.aspect <= 1.6],
  ]
  printResult('proposed (no filter)', evaluate(faces, proposedSelector, 4, encode, base))
  for (const [name, keep] of signals) {
    printResult(`+ ${name}`, evaluate(faces, filteredSelector(keep), 4, encode, base))
  }

  console.log('\nreferences per identity (proposed, stored margin)')
  console.log(HEADER)
  for (const k of [1, 2, 3, 4, 5, 6, 8]) {
    printResult(`k=${k}`, evaluate(faces, proposedSelector, k, encode, base))
  }

  console.log('\noperating point (proposed selector, stored margin)')
  console.log(HEADER)
  for (const minGap of [0.1, 0.15, 0.25]) {
    for (const existingMinScore of [0.35, 0.42, 0.48, 0.6]) {
      printResult(
        `gap>=${minGap} s1>=${existingMinScore}`,
        evaluate(faces, proposedSelector, 4, encode, { ...base, minGap, existingMinScore }),
      )
    }
  }
}
