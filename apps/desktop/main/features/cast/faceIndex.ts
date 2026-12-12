import * as castRepo from '~/shared/db/repository/castMembers'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import { faceDataVersion } from '~/shared/db/repository/faceData'
import { embeddingModel } from './faceEmbedding'
import { centreVector, fromBlob, withHubScores, type GalleryEntry, type PoolFace } from './faceVector'

/**
 * A series' face index: the cast's calibrated centroids plus every face that already says who it is, centred and
 * held in memory, so castId, grouping, castResolve, single-panel identify and the tag picker all match against ONE
 * built copy instead of each re-reading thousands of vectors from SQLite.
 *
 * It is a cache with one rule: it is rebuilt when the face data changes. Every write to that data bumps
 * `faceDataVersion` (shared/db/repository/faceData.ts), so nothing calls an invalidate, and nothing can forget to.
 * The vectors sit in one contiguous Float32Array (each `PoolFace.v` is a view into it), which is the shape a
 * matrix backend (onnxruntime, or FAISS) would take if a series ever outgrows brute force; at ~5k faces, brute
 * force answers one face in under 5 ms.
 *
 * Hub scores (`withHubScores`, the CSLS correction naming relies on) are the expensive part, so they are computed
 * once per build and only when naming first asks (`loadGallery`). The picker's ordering doesn't need them
 * (`loadRankingGallery`): over 585 faces it put the true name in the top five 99.8% of the time without them,
 * 99.7% with, and opened in ~130 ms instead of ~3.5 s after every change.
 */

/** Gallery centroids plus the corpus mean they were centred against — the two are only meaningful together. */
export interface Gallery {
  entries: GalleryEntry[]
  mean: Float32Array
  /**
   * Every face in the series that already says who it is — named faces,
   * reference crops, and ignored faces voting "nobody" — centred against
   * `mean`. What `knnVote` names from. Empty on a series with no names yet,
   * where the centroids in `entries` are all there is.
   */
  pool: PoolFace[]
}

interface Built {
  entries: GalleryEntry[]
  mean: Float32Array
  pool: PoolFace[]
  hubbed: PoolFace[] | null
}

// ponytail: one series held at a time (~10 MB at 5k faces); opening another series rebuilds. A per-series map if
// switching between series ever shows up in the timings.
let cached: { key: string; built: Built | null } | null = null

function current(seriesSlug: string): Built | null {
  const key = `${seriesSlug}|${embeddingModel()}|${faceDataVersion()}`
  if (cached?.key !== key) cached = { key, built: build(seriesSlug) }
  return cached.built
}

/**
 * The gallery naming matches against: the pool with hub scores. Read-only to callers; it is shared.
 *
 * Null when there is nothing usable to match against, rather than matching badly: fewer than two members (a gap
 * needs a runner-up), a stale `embeddingModel`, or members whose centroids were centred against different means.
 * That last one is the subtle failure — mixing centroids from different corpus means compares vectors from
 * different spaces and produces confident nonsense, so it's checked rather than assumed.
 */
export function loadGallery(seriesSlug: string): Gallery | null {
  const built = current(seriesSlug)
  if (!built) return null
  if (!built.hubbed) {
    const started = Date.now()
    built.hubbed = withHubScores(built.pool)
    console.info(`[faceIndex] ${seriesSlug}: hub scores for ${built.pool.length} faces in ${Date.now() - started}ms`)
  }
  return { entries: built.entries, mean: built.mean, pool: built.hubbed }
}

/** The same index without hub scores, for ordering a list a person picks from (see the module comment). */
export function loadRankingGallery(seriesSlug: string): Gallery | null {
  const built = current(seriesSlug)
  return built && { entries: built.entries, mean: built.mean, pool: built.pool }
}

function build(seriesSlug: string): Built | null {
  const started = Date.now()
  const members = castRepo.listCastMembersBySeries(seriesSlug)
  const tag = embeddingModel()
  // centroidScale is required, not optional: mixing calibrated and uncalibrated
  // entries compares scores measured in different units, which is the exact
  // failure this column exists to remove. `refreshSeriesEmbeddings` backfills it
  // for every member of the series, and castId runs that before it matches.
  const usable = members.filter((m) => m.centroid && m.centroidMean && m.centroidScale && m.embeddingModel === tag)
  if (usable.length < 2) return null

  const mean = fromBlob(usable[0].centroidMean as Buffer)
  const meanKey = (usable[0].centroidMean as Buffer).toString('base64')
  if (usable.some((m) => (m.centroidMean as Buffer).toString('base64') !== meanKey)) return null

  const pool = loadFacePool(seriesSlug, members, mean)
  const dim = mean.length
  const matrix = new Float32Array(pool.length * dim)
  pool.forEach((p, i) => {
    matrix.set(p.v, i * dim)
    p.v = matrix.subarray(i * dim, (i + 1) * dim)
  })
  console.info(`[faceIndex] ${seriesSlug}: ${usable.length} members, ${pool.length} faces built in ${Date.now() - started}ms`)
  return {
    entries: usable.map((m) => ({ name: m.name, centroid: fromBlob(m.centroid as Buffer), scale: m.centroidScale as number })),
    mean,
    pool,
    hubbed: null,
  }
}

/**
 * The examples `knnVote` names from, labelled with CANONICAL member names.
 *
 * A face's stored name is resolved through the registry (name or alias,
 * case-insensitive) rather than trusted as-is: old rows carry aliases and
 * stray capitalization, and a name that no longer resolves — a purged
 * descriptor like `NPC`, a deleted member — must not get a vote, or it would
 * name new faces after someone who is not in the cast.
 */
function loadFacePool(seriesSlug: string, members: ReturnType<typeof castRepo.listCastMembersBySeries>, mean: Float32Array): PoolFace[] {
  const canonical = new Map<string, string>()
  for (const m of members) {
    for (const n of [m.name, ...castRepo.aliasesOf(m)]) canonical.set(n.trim().toLowerCase(), m.name)
  }
  const pool: PoolFace[] = []
  for (const ref of castRepo.listRefsBySeries(seriesSlug)) {
    const label = members.find((m) => m.id === ref.castMemberId)?.name
    if (label && ref.embedding) pool.push({ label, v: centreVector(fromBlob(ref.embedding as Buffer), mean) })
  }
  for (const face of panelFacesRepo.listPoolFaces(seriesSlug, embeddingModel())) {
    const label = face.name ? canonical.get(face.name.trim().toLowerCase()) : null
    if (label === undefined) continue // named, but not anyone in the cast now
    if (label === null && !face.ignored) continue
    pool.push({ label, v: centreVector(fromBlob(face.embedding), mean), chapter: face.chapterNumber })
  }
  return pool
}
