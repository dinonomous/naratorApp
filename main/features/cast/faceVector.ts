/**
 * Pure vector math + BLOB codec for cast face embeddings. No ONNX, no Electron,
 * no DB — so `faceVector.check.ts` runs it under plain tsc + node.
 *
 * Every constant and choice below came out of a standalone prototype that ran
 * this cascade against the real DB read-only over 18 chapters. The prototype is
 * gone; its findings are the comments here and in faceMatch.ts.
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
 * -up gap 0.027 -> 0.119).
 *
 * Confirmed in production: cross-character centroid cosine spans -0.354..0.154
 * after centring, against 0.83..0.88 for raw CLIP.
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
  /** Third-best score, or null with a two-entry gallery. See `triageFace`. */
  third: number | null
}

/**
 * What to do with a face that `matchAgainstGallery` would not name.
 *
 * `existing` — same person as `best`, confidently.
 * `new`      — resembles nobody in the gallery; a genuinely new identity.
 * `defer`    — not confident either way. Leave it unnamed and let a later
 *              chapter re-run decide against a bigger gallery.
 */
export type FaceTriage = 'existing' | 'new' | 'defer'

/**
 * Thresholds measured by leave-one-out over the enrolled references (hold out
 * one ref with the member kept = KNOWN; hold out a whole member with the mean
 * rebuilt = UNKNOWN), 59 known / 61 unknown cases.
 *
 * They are deliberately PRECISION-biased with a wide defer band between them,
 * not tuned for accuracy. No vector-only rule got past ~76% balanced accuracy
 * on that data, which is nowhere near safe enough to act on every face — but
 * both tails are clean, and a deferred face costs nothing because castId
 * re-runs against a grown gallery anyway.
 *
 *   existing: gap >= MIN_GAP and s1 >= 0.48 -> 86% precision, 3 wrong merges
 *   new:      s1 < 0.28                     -> 82% precision, 5 wrong forks
 *
 * Together they decide ~35% of faces and defer the rest, which is the intended
 * trade: a wrong merge poisons a centroid permanently (see upsertCharacterFace's
 * replace-vs-add note), a deferral costs one re-run.
 */
export const EXISTING_MIN_SCORE = 0.48
export const NEW_MAX_SCORE = 0.28

/**
 * Identity decision for one ranked face. Absolute score, NOT the runner-up gap,
 * is what answers this question — measured, and it is a different question from
 * the one `matchAgainstGallery` answers.
 *
 * The gap tells you WHICH member a face is, once you already believe it is one
 * of them. It cannot tell you whether the face belongs to anybody at all: a
 * stranger still ranks somebody first, and that ordering is noise. Measured over
 * the same 120 cases, the gap scored 69% at the is-this-anyone question while
 * absolute score scored 76%, and the ratio of consecutive gaps — (s1-s2) against
 * (s2-s3) — scored 53%, barely better than chance, because s2-s3 is small and
 * noisy and dividing by it amplifies the noise rather than the signal.
 */
export function triageFace(score: number, gap: number, minGap: number): FaceTriage {
  if (gap >= minGap && score >= EXISTING_MIN_SCORE) return 'existing'
  if (score < NEW_MAX_SCORE) return 'new'
  return 'defer'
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
 * does — measured over 42 hand-verified faces.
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
    third: ranked[2]?.score ?? null,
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

/**
 * How many reference crops one identity gets. Measured, not guessed: the
 * leave-one-out sweep in scripts/ccip-eval.mjs only reaches usable KNOWN
 * accuracy at 3+ refs, and the members sitting at 1 ref are where nearly every
 * misidentification came from.
 */
export const REFS_PER_IDENTITY = 4

/** The box shape `pickReferenceFaces` needs — a detected face and its panel. */
export interface RefFaceBox {
  panelId: number
  x1: number
  y1: number
  x2: number
  y2: number
}

/**
 * Chooses which of an identity's detected faces become stored references.
 *
 * ONE FACE PER PANEL. Consecutive panels of the same shot yield near-identical
 * crops, and four copies of one pose is not four references — it is one
 * reference weighted four times, which drags the member's centroid onto that
 * single angle and defeats the whole point of enrolling several. Distinct
 * panels are the cheapest available proxy for distinct poses.
 *
 * Bigger box first within that, because every crop is upscaled to 512 square:
 * a 30px face is mush at reference size however good the pose is.
 */
/**
 * How close a face must sit to its cluster's representative before it may
 * become a STORED REFERENCE.
 *
 * Deliberately stricter than CLUSTER_SIM_THRESHOLD (0.5, which governs "name
 * these together"). The two questions are not the same: being confident enough
 * to give two faces one name for one chapter is cheap and reversible, while a
 * reference defines the member's centroid for every future chapter, so a wrong
 * one compounds.
 *
 * Measured on morgana-and-oz #1, the first real cold-start enrolment:
 *   Oz         0.783  same person  (correct)
 *   Mordecai   0.649  same person  (correct)
 *   Martha     0.539  DIFFERENT PERSON — a background witch holding a baby,
 *                     pulled into the cluster of the witch shouting in the
 *                     foreground, and stored as 2 of her 4 references.
 * 0.62 sits above the observed failure and below both observed successes.
 * Three labelled points is thin; it is still measurement rather than the guess
 * 0.5 was. Re-derive it the way MIN_GAP was derived once more chapters exist.
 */
export const REF_MIN_SIM = 0.62

/**
 * Drops cluster members too far from the representative to be trusted as
 * references. A face with no vector cannot be judged, so it is dropped too —
 * the representative itself always survives (it is its own comparison).
 */
export function coherentRefs<T>(
  items: T[],
  vector: (item: T) => Float32Array | null | undefined,
  representative: Float32Array,
  mean: Float32Array,
  minSim: number = REF_MIN_SIM,
): T[] {
  const rep = centreVector(representative, mean)
  return items.filter((item) => {
    const v = vector(item)
    if (!v) return false
    return cosineSim(rep, centreVector(v, mean)) >= minSim
  })
}

export function pickReferenceFaces<T>(
  items: T[],
  box: (item: T) => RefFaceBox,
  limit: number = REFS_PER_IDENTITY,
): T[] {
  if (limit <= 0) return []
  const area = (t: T) => {
    const b = box(t)
    return Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1)
  }
  const seenPanels = new Set<number>()
  const picked: T[] = []
  for (const item of [...items].sort((a, b) => area(b) - area(a))) {
    const panelId = box(item).panelId
    if (seenPanels.has(panelId)) continue
    seenPanels.add(panelId)
    picked.push(item)
    if (picked.length >= limit) break
  }
  return picked
}
