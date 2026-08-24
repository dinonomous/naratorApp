/**
 * Pure vector math + BLOB codec for cast face embeddings. No ONNX, no Electron,
 * no DB — so `faceVector.check.ts` runs it under plain tsc + node.
 *
 * Mirrors cv-character-id/geometry.js, which is where the behaviour was
 * measured. Kept as a copy rather than shared: the prototype is deliberately
 * standalone (it runs outside main/ against the DB read-only), and coupling the
 * two would drag Electron-bound code into it.
 */

/** Float32LE round-trip. SQLite BLOB in, typed array out. */
export function toBlob(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength)
}

export function fromBlob(b: Buffer): Float32Array {
  // Copy rather than view: better-sqlite3's Buffer may sit in a pooled
  // allocation whose byteOffset isn't 4-aligned, which a Float32Array view
  // rejects outright.
  const copy = Buffer.from(b)
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4)
}

export function l2Normalize(v: Float32Array): Float32Array {
  let norm = 0
  for (const x of v) norm += x * x
  norm = Math.sqrt(norm) || 1
  return v.map((x) => x / norm)
}

/**
 * Mean of a set of embeddings — the corpus centre that matching subtracts.
 * CLIP image vectors share a large common component, so raw cosine between any
 * two sits in a narrow high band and mostly reports "both are CLIP vectors".
 * Removing this is what makes identity visible (measured: median best-vs-runner
 * -up gap 0.027 -> 0.119). See cv-character-id/PLAN.md.
 */
export function meanVector(vectors: Float32Array[]): Float32Array {
  const mean = new Float32Array(vectors[0].length)
  for (const v of vectors) for (let i = 0; i < v.length; i++) mean[i] += v[i] / vectors.length
  return mean
}

/** Subtracts `mean` and re-normalizes — the space matching actually happens in. */
export function centreVector(v: Float32Array, mean: Float32Array): Float32Array {
  const c = new Float32Array(v.length)
  for (let i = 0; i < v.length; i++) c[i] = v[i] - mean[i]
  return l2Normalize(c)
}

/**
 * A cast member's centroid: the mean of its *centred* references, renormalized.
 *
 * Centred, not raw — centring renormalizes each vector, so averaging raw and
 * then centring is a different (and worse) quantity. This is also why a stored
 * centroid is only comparable against the exact mean it came from.
 *
 * Chosen over max-over-references on measurement, not taste: max grows with the
 * number of samples, so a member with more references outbids one with fewer on
 * chance alone, and it scored worse than using a single reference.
 */
export function centroidOf(refs: Float32Array[], mean: Float32Array): Float32Array {
  return l2Normalize(meanVector(refs.map((r) => centreVector(r, mean))))
}

export interface GalleryEntry {
  name: string
  centroid: Float32Array
}

export interface Match {
  /** The accepted name, or null when the decision was too close to call. */
  name: string | null
  /** Best candidate regardless of acceptance — lets a caller see a rejected guess. */
  best: string
  runnerUp: string
  score: number
  gap: number
}

/**
 * Ranks a face embedding against gallery centroids and applies the gap rule.
 *
 * Lives here rather than in faceMatch.ts so it stays reachable from a plain
 * tsc + node check: it is the decision worth testing, and faceMatch.ts pulls in
 * piscina, ONNX and the DB.
 *
 * `minGap` is a margin, not a similarity floor. After centring, absolute cosine
 * still barely separates identities in this space, but the gap to the runner-up
 * does — measured over 42 hand-verified faces (cv-character-id/PLAN.md).
 * Requires at least two entries: without a runner-up there is no gap, and
 * "closest of one" is not evidence of anything.
 */
export function matchAgainstGallery(
  embedding: Float32Array,
  entries: GalleryEntry[],
  mean: Float32Array,
  minGap: number,
): Match {
  if (entries.length < 2) throw new Error('gallery needs at least 2 entries to form a gap')

  const q = centreVector(embedding, mean)
  const ranked = entries
    .map((e) => ({ name: e.name, score: cosineSim(q, e.centroid) }))
    .sort((a, b) => b.score - a.score)

  const gap = ranked[0].score - ranked[1].score
  return {
    name: gap >= minGap ? ranked[0].name : null,
    best: ranked[0].name,
    runnerUp: ranked[1].name,
    score: ranked[0].score,
    gap,
  }
}

export function cosineSim(a: Float32Array, b: Float32Array): number {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb)
  return denom > 0 ? dot / denom : 0
}
