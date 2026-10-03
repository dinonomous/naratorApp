import { centreVector, cosineSim } from './faceVector'

/**
 * Groups a chapter's unnamed faces into identities, by vector alone.
 *
 * Pure — no DB, no ONNX, no Electron — so `tools/checks/faceGroups.check.ts` runs it
 * under plain tsc + node.
 */

export interface FaceGroup<T> {
  /** Every face in this identity. */
  members: T[]
  /**
   * The medoid — the member closest to the group's own centre.
   *
   * Returned here because `coherentRefs`, `matchAgainstGallery` and the eval
   * each need ONE vector for the group, and the old answer ("whichever face
   * came first") is the order-dependence this module removes.
   */
  representative: T
}

/**
 * Average-linkage agglomerative clustering, in the CENTRED space.
 *
 * Centred because raw CLIP cosine mostly reports "both are CLIP vectors" (see
 * `meanVector`).
 *
 * Average linkage, not the greedy pass this replaces. That compared each face
 * to a cluster's FIRST member, so panel order changed the result, and it
 * chained: A~B plus B~C merged A with C — how two characters fuse. Complete
 * linkage is too strict for varied angles.
 *
 * A null embedding is dropped, not grouped: it cannot be judged. Singletons
 * ARE groups — size 1 is the significance signal.
 *
 * ponytail: naive O(n³), full matrix + a rescan per merge. ≤ ~200 unnamed
 * faces per chapter (morgana ch1: 50), so microseconds. Revisit above ~1000.
 */
export function groupFaces<T>(
  items: T[],
  embeddingOf: (item: T) => Float32Array | null | undefined,
  mean: Float32Array,
  threshold: number,
): FaceGroup<T>[] {
  const usable: { item: T; vector: Float32Array }[] = []
  for (const item of items) {
    const v = embeddingOf(item)
    if (v) usable.push({ item, vector: centreVector(v, mean) })
  }
  if (usable.length === 0) return []

  const sim = usable.map((a) => usable.map((b) => cosineSim(a.vector, b.vector)))
  let clusters = usable.map((_, i) => [i])

  const averageSim = (a: number[], b: number[]): number => {
    let total = 0
    for (const i of a) for (const j of b) total += sim[i][j]
    return total / (a.length * b.length)
  }

  for (;;) {
    let best = threshold
    let pair: [number, number] | null = null
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const s = averageSim(clusters[i], clusters[j])
        if (s >= best) {
          best = s
          pair = [i, j]
        }
      }
    }
    if (!pair) break
    const [i, j] = pair
    clusters[i] = clusters[i].concat(clusters[j])
    clusters = clusters.filter((_, k) => k !== j)
  }

  return clusters
    .map((members) => ({
      members: members.map((i) => usable[i].item),
      representative: usable[medoid(members, sim)].item,
    }))
    .sort((a, b) => b.members.length - a.members.length)
}

/**
 * The single member that best stands for a set — the one closest to its centre.
 *
 * Exported because callers outside clustering need it too: naming a group has
 * to pick ONE face to measure reference coherence against, and reaching for it
 * by clustering at an impossible threshold was a trick, not an answer.
 */
export function medoidOf<T>(items: T[], embeddingOf: (item: T) => Float32Array, mean: Float32Array): T {
  const centred = items.map((i) => centreVector(embeddingOf(i), mean))
  const sim = centred.map((a) => centred.map((b) => cosineSim(a, b)))
  return items[
    medoid(
      items.map((_, i) => i),
      sim,
    )
  ]
}

/** The member with the highest total similarity to its own cluster. */
function medoid(members: number[], sim: number[][]): number {
  let bestIndex = members[0]
  let bestScore = -Infinity
  for (const i of members) {
    let score = 0
    for (const j of members) score += sim[i][j]
    if (score > bestScore) {
      bestScore = score
      bestIndex = i
    }
  }
  return bestIndex
}
