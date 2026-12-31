import * as castRepo from '~/shared/db/repository/castMembers'
import { faceDataVersion } from '~/shared/db/repository/faceData'
import { embeddingModel } from './faceEmbedding'
import { fromBlob, type GalleryEntry } from './faceVector'

/**
 * A series' face gallery: one calibrated centroid per confirmed cast member, centred against the series mean.
 *
 * Only the reference crops a person enrolled build it (`cast_members` centroids from `cast_member_refs`). Automatic
 * names on panel faces are display-only and never enter matching, so nothing automatic can move the gallery.
 *
 * It is a cache with one rule: it is rebuilt when the face data changes. Every write to that data bumps
 * `faceDataVersion` (shared/db/repository/faceData.ts), so nothing calls an invalidate, and nothing can forget to.
 */
export interface Gallery {
  entries: GalleryEntry[]
  /** The corpus mean the centroids were centred against — the two are only meaningful together. */
  mean: Float32Array
}

// ponytail: one series held at a time; opening another series rebuilds. A per-series map if switching between
// series ever shows up in the timings.
let cached: { key: string; built: Gallery | null } | null = null

function current(seriesSlug: string): Gallery | null {
  const key = `${seriesSlug}|${embeddingModel()}|${faceDataVersion()}`
  if (cached?.key !== key) cached = { key, built: build(seriesSlug) }
  return cached.built
}

/**
 * The gallery naming matches against. Null when there is nothing usable to match against, rather than matching
 * badly: fewer than two members (a gap needs a runner-up), a stale `embeddingModel`, or members whose centroids
 * were centred against different means. That last one is the subtle failure — mixing centroids from different
 * corpus means compares vectors from different spaces and produces confident nonsense, so it's checked rather
 * than assumed.
 */
export function loadGallery(seriesSlug: string): Gallery | null {
  return current(seriesSlug)
}

function build(seriesSlug: string): Gallery | null {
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

  console.info(`[faceIndex] ${seriesSlug}: ${usable.length} members built in ${Date.now() - started}ms`)
  return {
    entries: usable.map((m) => ({ name: m.name, centroid: fromBlob(m.centroid as Buffer), scale: m.centroidScale as number })),
    mean,
  }
}
