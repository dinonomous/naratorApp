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
  return centroidWithScale(refs, mean).centroid
}

/**
 * The centroid AND the length of the mean before it was renormalized.
 *
 * That length is the member's own score scale: a query that matches this
 * identity as well as its own references do scores exactly `scale` against the
 * normalized centroid. It is `sqrt((1 + (k-1)·ρ)/k)` for k references of
 * average pairwise similarity ρ — verified to three decimals against every
 * member of the live gallery — so it is a property of the REFERENCE SET, not
 * of the face.
 *
 * `centroidOf` threw it away, which is why `cos(q, centroid)` was on a
 * different scale for every member and one global gap could not fit any of
 * them. See `cast_members.centroidScale`.
 */
export function centroidWithScale(refs: Float32Array[], mean: Float32Array): { centroid: Float32Array; scale: number } {
  const summed = meanVector(refs.map((r) => centreVector(r, mean)))
  let norm = 0
  for (const x of summed) norm += x * x
  return { centroid: l2Normalize(summed), scale: Math.sqrt(norm) }
}

export interface GalleryEntry {
  name: string
  centroid: Float32Array
  /**
   * This member's own score scale (`centroidWithScale`). Omitted means 1, i.e.
   * the raw uncalibrated cosine — only correct when every entry omits it.
   */
  scale?: number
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
 *
 * Each score is divided by that member's own scale (`GalleryEntry.scale`)
 * before ranking. Without it the gap subtracts two numbers measured in
 * different units — a member whose scale is 0.458 can rank first on its own
 * face and still lose the gap to a rival whose scale is 0.865. Measured on 96
 * hand-labelled faces, calibrating lifted correctly-named from 7.3% to 50% AND
 * rank-1 from 70.8% to 83.3%: it changes who wins, not just whether the winner
 * is accepted.
 */
export function matchAgainstGallery(
  embedding: Float32Array,
  entries: GalleryEntry[],
  mean: Float32Array,
  minGap: number,
  minScore = -Infinity,
): Match {
  if (entries.length < 2) throw new Error('gallery needs at least 2 entries to form a gap')

  return matchCentred(centreVector(embedding, mean), entries, minGap, minScore)
}

/**
 * `matchAgainstGallery` for a query that is ALREADY in the centred space.
 *
 * Exists for the group path: a group's query is the mean of its faces' centred
 * vectors, and centring is not linear (it renormalizes each vector), so
 * mean-then-centre is a different and worse quantity than centre-then-mean.
 * Passing that mean back through `matchAgainstGallery` would centre it twice.
 */
export function matchCentred(q: Float32Array, entries: GalleryEntry[], minGap: number, minScore = -Infinity): Match {
  if (entries.length < 2) throw new Error('gallery needs at least 2 entries to form a gap')

  const ranked = entries.map((e) => ({ name: e.name, score: cosineSim(q, e.centroid) / (e.scale || 1) })).sort((a, b) => b.score - a.score)

  const gap = ranked[0].score - ranked[1].score
  return {
    name: gap >= minGap && ranked[0].score >= minScore ? ranked[0].name : null,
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
 * leave-one-out sweep in tools/scripts/ccip-eval.mjs only reaches usable KNOWN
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
 * Which faces may become STORED REFERENCES: the ones that look more like this
 * identity than like anyone else in the gallery.
 *
 * Replaces a fixed cosine floor (REF_MIN_SIM = 0.62), which was measured on
 * three points from tight greedy clusters and did not survive contact with
 * average-linkage groups. Measured on the hand-labelled chapter: within one
 * identity, centred similarity to its own medoid runs 1.00 down to -0.08 with a
 * median of 0.35, so 0.62 admitted ONE of Morgana's 17 faces — the medoid
 * comparing to itself. `REFS_PER_IDENTITY` was unreachable, and the gallery's
 * diversity came only from the accident of her being split across four groups.
 *
 * No absolute threshold can work in a space where the same person spans that
 * range. This is the discriminative test `matchAgainstGallery` already makes
 * for naming, and it calibrates itself: 16/17 for Morgana and 6/6 for Martha,
 * while still rejecting the one face of hers that leans toward a rival.
 *
 * With no rivals (a one-member gallery) nothing can be excluded, so everything
 * with a vector is admitted.
 */
export function admissibleRefs<T>(
  items: T[],
  vector: (item: T) => Float32Array | null | undefined,
  /** This identity's centroid — CENTRED, as `centroidOf` returns. */
  ownCentroid: Float32Array,
  /** The other members' centroids, centred against the same `mean`. */
  rivalCentroids: Float32Array[],
  mean: Float32Array,
): T[] {
  return items.filter((item) => {
    const v = vector(item)
    if (!v) return false
    // Same comparison matchAgainstGallery makes: centre the query, cosine
    // against centroids that are already in that space.
    const q = centreVector(v, mean)
    const mine = cosineSim(q, ownCentroid)
    return rivalCentroids.every((rival) => mine > cosineSim(q, rival))
  })
}

/**
 * Every member in the order the tagged picker offers them: by calibrated centroid score. The picker lists members
 * this does not mention after them, so every enrolled member appears.
 */
export function rankMembers(q: Float32Array, entries: GalleryEntry[]): string[] {
  return entries
    .map((e) => ({ name: e.name, score: cosineSim(q, e.centroid) / (e.scale || 1) }))
    .sort((a, b) => b.score - a.score)
    .map((e) => e.name)
}

/** One stored reference that resembles somebody else more than its own member. */
export interface LeaningRef<T> {
  ref: T
  member: string
  /** Calibrated similarity to its OWN member, built without this reference. */
  own: number
  /** The rival it resembles more, and by how much. */
  rival: string
  rivalScore: number
}

/**
 * Audits an enrolled gallery: which stored references look more like a RIVAL
 * member than like the member they are filed under.
 *
 * The same discriminative test `admissibleRefs` makes before admitting a face,
 * turned around and pointed at what is already stored — because nothing ever
 * re-checked. Measured on the live registry, 27 of 122 references (22%) fail
 * it; one member's six references turned out to be at least three different
 * people, and its centroid attracted strangers in every experiment.
 *
 * LEAVE-ONE-OUT: a reference is compared against its own member's centroid
 * rebuilt WITHOUT it. Included, it drags that centroid toward itself — and the
 * fewer references a member has the more it does, so exactly the thin galleries
 * that are most easily poisoned would be the ones that hide it. A member with
 * one reference cannot be audited at all and is skipped.
 *
 * Scores are calibrated by each centroid's own scale, like `matchCentred`:
 * comparing an uncalibrated similarity against one member to an uncalibrated
 * similarity against another is the very bug this audit is looking for.
 */
export function leaningRefs<T>(
  members: { name: string; refs: T[] }[],
  vector: (ref: T) => Float32Array,
  mean: Float32Array,
): LeaningRef<T>[] {
  const built = members.map((m) => ({ ...m, ...centroidWithScale(m.refs.map(vector), mean) }))
  const found: LeaningRef<T>[] = []

  for (const member of built) {
    if (member.refs.length < 2) continue
    for (const ref of member.refs) {
      const others = member.refs.filter((r) => r !== ref)
      const own = centroidWithScale(others.map(vector), mean)
      const q = centreVector(vector(ref), mean)
      const ownScore = cosineSim(q, own.centroid) / (own.scale || 1)

      let rival = ''
      let rivalScore = -Infinity
      for (const other of built) {
        if (other.name === member.name) continue
        const score = cosineSim(q, other.centroid) / (other.scale || 1)
        if (score > rivalScore) {
          rivalScore = score
          rival = other.name
        }
      }
      if (rival && rivalScore >= ownScore) {
        found.push({ ref, member: member.name, own: ownScore, rival, rivalScore })
      }
    }
  }
  return found.sort((a, b) => b.rivalScore - b.own - (a.rivalScore - a.own))
}

/**
 * Chooses which admitted faces actually become references.
 *
 * TWO rules, and they pull in the same direction.
 *
 * ONE FACE PER PANEL, because consecutive panels of one shot yield near
 * identical crops — four copies of a pose is one reference weighted four times,
 * which drags the centroid onto that single angle.
 *
 * Then FARTHEST-POINT from the medoid outward: having taken the most typical
 * face, take the one least like what is already held, and repeat. The centroid
 * is an estimator of the identity's mean, so the sample wants SPREAD; picking
 * by similarity concentrates it on the mode and leaves the profile shots
 * unrepresented. This is the long-standing DEND-over-MDIST result from
 * biometric template selection, and it is confirmed here — using every face
 * (`all`) scored the worst runner-up margin of any strategy measured, so more
 * is not better, only more DIFFERENT is.
 *
 * Size is a floor, not a ranking: it is resolution, not quality. A 30px face
 * upscaled to 224 is mush whatever its angle, but between two legible faces the
 * bigger one is not the better reference.
 */
export function pickReferenceFaces<T>(
  items: T[],
  box: (item: T) => RefFaceBox,
  vector: (item: T) => Float32Array,
  mean: Float32Array,
  limit: number = REFS_PER_IDENTITY,
): T[] {
  if (limit <= 0 || items.length === 0) return []

  const centred = new Map<T, Float32Array>(items.map((i) => [i, centreVector(vector(i), mean)]))
  const totalSim = (item: T) => items.reduce((sum, other) => sum + cosineSim(centred.get(item)!, centred.get(other)!), 0)

  let best = items[0]
  let bestScore = -Infinity
  for (const item of items) {
    const score = totalSim(item)
    if (score > bestScore) {
      bestScore = score
      best = item
    }
  }

  const picked = [best]
  const usedPanels = new Set([box(best).panelId])
  while (picked.length < limit) {
    let next: T | null = null
    let nearest = Infinity
    for (const item of items) {
      if (usedPanels.has(box(item).panelId)) continue
      const sim = Math.max(...picked.map((p) => cosineSim(centred.get(item)!, centred.get(p)!)))
      if (sim < nearest) {
        nearest = sim
        next = item
      }
    }
    if (!next) break
    picked.push(next)
    usedPanels.add(box(next).panelId)
  }
  return picked
}
