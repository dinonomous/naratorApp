import sharp from 'sharp'
import { nameFaceFromNarration, verifySameCharacter } from './castEnroll'
import { upsertCharacterFace } from './castRegistry'
import { embedFaces } from './faceEmbedding'
import { centreVector, coherentRefs, cosineSim, fromBlob, meanVector, pickReferenceFaces, REFS_PER_IDENTITY } from './faceVector'
import { loadGallery, MIN_GAP } from './faceMatch'
import { matchAgainstGallery, triageFace, type FaceTriage } from './faceVector'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import log from '~/core/logger'
import type { StageRunContext } from '~/pipeline/types'
import { openChapter, type ChapterImage } from '~/shared/media/panelImage'
import { cropRaw, rawInput } from '~/shared/media/rawImage'
import { resolvePath } from '~/shared/storage'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import type { Panel, PanelFace } from '~/shared/db/schema'

/**
 * Detector-first cast enrolment: the `castEnroll` pipeline stage.
 *
 * castId ran before narration and detected every face in the chapter; the
 * candidates here are exactly the ones it could not confidently name
 * (`panel_faces.name IS NULL`). Grounded in a real detected face throughout,
 * so nothing here can register a cast member who was never on screen — unlike
 * the original flow, where the narrator invented a NAME from written panel
 * notes and enrolment then hunted for a face to attach it to.
 *
 * Two ordering facts this file depends on:
 * - it runs AFTER narration, so `narration_results` exists to name faces from;
 * - it runs ONCE per chapter, not per narration batch. The batch version
 *   re-ran castId for the whole chapter on any change, restarting
 *   ctx.onProgress mid-run, which is why it was disabled.
 */

/**
 * ponytail: one fixed cosine-similarity threshold for "same person within
 * this chapter", not a proper clustering algorithm — greedy single-pass against
 * each cluster's first member. Unmeasured (no labelled data for
 * within-batch-only clustering the way MIN_GAP had a 42-face sweep). Upgrade
 * path: measure against real batches once this has run for a while, the same
 * way MIN_GAP was tuned.
 */
const CLUSTER_SIM_THRESHOLD = 0.5


interface Candidate {
  face: PanelFace
  embedding: Float32Array
  crop: Buffer
}

interface Cluster {
  representative: Candidate
  /** Every face in this identity — the pool `pickReferences` draws from. */
  members: Candidate[]
  faceIds: number[]
  /** Every panel this identity was detected in — drives narration and co-presence. */
  panelIds: number[]
}


function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('cancelled')
}

/**
 * Crops the stored (already margin-expanded) face boxes out of their panels and
 * encodes them, one open chapter image and one batched encoder pass per call.
 *
 * A face already identified by castId carries its vector on the row; only the
 * crop still has to be cut, because the LLM verification steps below need a
 * picture to send. Faces from panels in other chapters are skipped rather than
 * opening a second strip — a chapter's panels are all in one strip.
 */
async function loadCandidates(panelIds: number[], faces: PanelFace[], signal?: AbortSignal): Promise<Candidate[]> {
  const panels = panelIds.map((id) => panelsRepo.getPanel(id)).filter((p): p is Panel => !!p)
  if (panels.length === 0) return []

  const chapterId = panels[0].chapterId
  const byId = new Map(panels.filter((p) => p.chapterId === chapterId).map((p) => [p.id, p]))
  const chapter = await openChapter(chapterId)
  if (!chapter) return []

  try {
    const cut: { face: PanelFace; crop: Buffer }[] = []
    for (const face of faces) {
      checkCancelled(signal)
      const panel = byId.get(face.panelId)
      const crop = panel ? await cropFace(chapter, panel, face) : null
      if (crop) cut.push({ face, crop })
    }

    // castId already embedded whatever it could; only re-encode what has no vector.
    const missing = cut.filter((c) => !c.face.embedding)
    const fresh = await embedFaces(missing.map((c) => c.crop))
    const byFaceId = new Map(missing.map((c, i) => [c.face.id, fresh[i]]))

    return cut.map(({ face, crop }) => ({
      face,
      crop,
      embedding: face.embedding ? fromBlob(face.embedding as Buffer) : byFaceId.get(face.id)!,
    }))
  } finally {
    chapter.close()
  }
}

/** PNG bytes for one stored face box — what the LLM verification calls take. */
async function cropFace(chapter: ChapterImage, panel: Panel, face: PanelFace): Promise<Buffer | null> {
  const panelImage = chapter.crop(panel)
  if (!panelImage) return null

  const crop = cropRaw(panelImage, {
    left: face.x1,
    top: face.y1,
    width: face.x2 - face.x1,
    height: face.y2 - face.y1,
  })
  if (!crop) {
    log.warn(`[Cast Enroll] Face ${face.id} box falls outside its panel`)
    return null
  }
  return sharp(crop.data, rawInput(crop)).png().toBuffer()
}

/** Greedy single-pass clustering — see CLUSTER_SIM_THRESHOLD's ponytail note. */
function clusterCandidates(candidates: Candidate[], mean: Float32Array): Cluster[] {
  const clusters: Cluster[] = []
  for (const c of candidates) {
    const centred = centreVector(c.embedding, mean)
    const match = clusters.find((cl) => cosineSim(centred, centreVector(cl.representative.embedding, mean)) >= CLUSTER_SIM_THRESHOLD)
    if (match) {
      match.members.push(c)
      match.faceIds.push(c.face.id)
      if (!match.panelIds.includes(c.face.panelId)) match.panelIds.push(c.face.panelId)
    } else {
      clusters.push({ representative: c, members: [c], faceIds: [c.face.id], panelIds: [c.face.panelId] })
    }
  }
  return clusters
}

/** Raw-image bbox + path for a face's own panel — see cast/router.ts's assignDetectedFace, same transform. */
function rawImageTargetFor(face: PanelFace): { rawImagePath: string; bbox: { x1: number; y1: number; x2: number; y2: number } } | null {
  const panel = panelsRepo.getPanel(face.panelId)
  if (!panel) return null
  const chapter = chaptersRepo.getChapter(panel.chapterId)
  if (!chapter?.rawImageAssetId) return null
  const rawImagePath = resolvePath(chapter.rawImageAssetId)
  if (!rawImagePath) return null
  const bx1 = panel.bboxX1 ?? 0
  const by1 = panel.bboxY1 ?? 0
  return {
    rawImagePath,
    bbox: { x1: bx1 + face.x1, y1: by1 + face.y1, x2: bx1 + face.x2, y2: by1 + face.y2 },
  }
}

/**
 * `castMemberId` is what stops a label creating an identity: when the vector
 * already decided who this is, the write attaches to THAT member and the name
 * is only a label (recorded as an alias if it differs). See castRegistry.
 *
 * Writes up to REFS_PER_IDENTITY crops, not one. The FIRST carries the caller's
 * mode — 'replace' for a new identity, so a wrong guess is still self-correcting
 * next chapter (see upsertCharacterFace) — and the rest always append, so the
 * replace clears the old set exactly once instead of each crop wiping the one
 * before it.
 */
async function writeName(
  seriesSlug: string,
  cluster: Cluster,
  name: string,
  description: string | undefined,
  mode: 'add' | 'replace',
  castMemberId?: number,
  refLimit = REFS_PER_IDENTITY,
  /** The space the cluster's similarities were measured in — see coherentRefs. */
  clusterMean?: Float32Array,
): Promise<void> {
  // An identity we were already attached to stays named even when refLimit is 0
  // (it has its full set already) or every crop fails to resolve.
  const attachedToExisting = castMemberId !== undefined
  let written = 0
  // Coherence FIRST, then the one-per-panel pick. Clustering admits a face at
  // 0.5 similarity, which is loose enough to have pulled a different character
  // into one cluster on the first real cold-start run; anything that loose must
  // not reach the gallery.
  const trusted = clusterMean
    ? coherentRefs(cluster.members, (c) => c.embedding, cluster.representative.embedding, clusterMean)
    : cluster.members
  for (const candidate of pickReferenceFaces(trusted, (c) => c.face, refLimit)) {
    const target = rawImageTargetFor(candidate.face)
    if (!target) continue
    const member = await upsertCharacterFace({
      seriesSlug,
      rawImagePath: target.rawImagePath,
      bbox: target.bbox,
      name,
      description,
      mode: written === 0 ? mode : 'add',
      castMemberId,
    })
    // The first write may have CREATED the member; the appends must land on it
    // rather than resolving the name again.
    castMemberId = member.id
    written++
  }
  if (written === 0 && !attachedToExisting) return
  for (const faceId of cluster.faceIds) panelFacesRepo.setName(faceId, name)
}

export interface CastEnrollResult {
  /** Identities newly created this chapter. */
  created: string[]
  /** Clusters attached to an already-known identity. */
  attached: string[]
  /** Clusters left unnamed because no decision was safe. */
  deferred: number
}

/** Narration for the panels an identity appears in, plus one panel either side for context. */
function narrationForPanels(
  chapterId: number,
  panelIds: number[],
): { text: string; panelIndexes: number[] } {
  const panels = panelsRepo.listPanelsByChapter(chapterId)
  const indexById = new Map(panels.map((p) => [p.id, p.panelIndex]))
  const wanted = new Set<number>()
  for (const id of panelIds) {
    const idx = indexById.get(id)
    if (idx === undefined) continue
    // +/-1: a face often appears a beat before or after it is named.
    for (const n of [idx - 1, idx, idx + 1]) wanted.add(n)
  }

  const lines = narrationResultsRepo
    .listLatestNarrationResultsByChapter(chapterId)
    .filter((n) => wanted.has(n.panelIndex))
    .sort((a, b) => a.panelIndex - b.panelIndex)

  return {
    text: lines.map((n) => `Panel ${n.panelIndex}: ${n.text.trim()}`).join('\n'),
    panelIndexes: [...wanted].sort((a, b) => a - b),
  }
}

/** Names already confidently on OTHER faces in the same panels — a hard exclusion for naming. */
function coPresentNames(panelIds: number[], ownFaceIds: number[]): string[] {
  const own = new Set(ownFaceIds)
  const names = new Set<string>()
  for (const faces of panelFacesRepo.listByPanelIds(panelIds).values()) {
    for (const f of faces) {
      if (!own.has(f.id) && f.name) names.add(f.name)
    }
  }
  return [...names]
}

/**
 * `castEnroll` stage: decide who this chapter's still-unnamed faces are, once
 * per identity, after narration has been written.
 *
 * Chapter-level on purpose. The previous design ran per narration batch and
 * re-ran castId for the WHOLE chapter whenever it changed anything, which
 * restarted `ctx.onProgress` from zero mid-run and made the progress bar jump
 * backwards — that is why the graph node was disabled. Running once, after
 * narration, removes the mid-batch re-run entirely, and clustering across the
 * whole chapter means a character seen in batches 1 and 5 is one decision
 * rather than two competing ones.
 *
 * **The vector decides identity; the model only supplies a label.** A name can
 * no longer create a character: `triageFace` says whether this face is someone
 * already enrolled, someone new, or too close to call, and only the last-resort
 * `new` branch asks a model what to call them. That inversion is the fix for
 * duplicate identities — the old flow resolved identity by name string, so one
 * nickname ("Michael" for "Mickey") forked a second member for a face already
 * in the gallery.
 *
 * Never fails the chapter: enrolment is additive, and a deferred face costs
 * nothing because castId re-runs against a grown gallery later.
 */
export async function castEnrollStage(ctx: StageRunContext): Promise<void> {
  const { seriesSlug, chapterId, signal } = ctx
  const result: CastEnrollResult = { created: [], attached: [], deferred: 0 }

  const panels = panelsRepo.listPanelsByChapter(chapterId)
  if (panels.length === 0) return
  const panelIds = panels.map((p) => p.id)

  const unnamed: PanelFace[] = []
  for (const faces of panelFacesRepo.listByPanelIds(panelIds).values()) {
    for (const f of faces) if (f.name === null) unnamed.push(f)
  }
  if (unnamed.length === 0) {
    log.info(`[Cast Enroll] ${seriesSlug} #${ctx.chapterNumber}: no unnamed faces`)
    ctx.onProgress?.(1, 1, 'nothing to enroll')
    return
  }

  const candidates = await loadCandidates(panelIds, unnamed, signal)
  if (candidates.length === 0) return

  const gallery = loadGallery(seriesSlug)
  const clusterMean = gallery?.mean ?? meanVector(candidates.map((c) => c.embedding))
  const clusters = clusterCandidates(candidates, clusterMean)
  log.info(
    `[Cast Enroll] ${seriesSlug} #${ctx.chapterNumber}: ${unnamed.length} unnamed faces -> ${clusters.length} identities`,
  )

  let done = 0
  for (const cluster of clusters) {
    checkCancelled(signal)
    ctx.onProgress?.(done, clusters.length, `${done}/${clusters.length} identities`)
    done++

    let memberId: number | null = null
    let label: string | null = null

    // --- 1. does the vector recognise this face? ---------------------------
    let decision: FaceTriage = 'new'
    let topName = ''
    if (gallery && gallery.entries.length >= 2) {
      const m = matchAgainstGallery(cluster.representative.embedding, gallery.entries, gallery.mean, MIN_GAP)
      decision = triageFace(m.score, m.gap, MIN_GAP)
      topName = m.best
      log.info(
        `[Cast Enroll]   identity ${done}/${clusters.length} (${cluster.faceIds.length} faces): ` +
          `${decision} — closest "${m.best}" s1=${m.score.toFixed(3)} gap=${m.gap.toFixed(3)}`,
      )

      if (decision === 'existing') {
        memberId = castRepo.getCastMemberByName(seriesSlug, topName)?.id ?? null
      } else if (decision === 'defer') {
        // The one model call that is a VISUAL question, not a naming one:
        // "are these the same drawn character?" — which is what models are
        // actually reliable at, unlike inventing identities from prose.
        const member = castRepo.getCastMemberByName(seriesSlug, topName)
        const refs = member
          ? castRepo.listRefs(member.id).map((r) => resolvePath(r.assetId)).filter((p): p is string => !!p)
          : []
        if (member && refs.length > 0) {
          const same = await verifySameCharacter(refs, cluster.representative.crop, topName, member.description, signal)
          if (same === true) memberId = member.id
        }
      }
    }

    // --- 2. only a genuinely unrecognised face gets named ------------------
    if (!memberId && decision !== 'defer') {
      const { text } = narrationForPanels(chapterId, cluster.panelIds)
      const coPresent = coPresentNames(cluster.panelIds, cluster.faceIds)
      const registry = castRepo
        .listCastMembersBySeries(seriesSlug)
        .map((m) => ({ name: m.name, description: m.description }))

      if (text.trim()) {
        label = await nameFaceFromNarration(
          cluster.representative.crop,
          { narration: text, registry, coPresent },
          signal,
        )
      }
      // A nickname for someone already enrolled joins them instead of forking.
      if (label) {
        const known = castRepo.findByNameOrAlias(seriesSlug, label)
        if (known) memberId = known.id
      }
    }

    if (!memberId && !label) {
      result.deferred++
      continue
    }

    const existing = memberId ? castRepo.getCastMember(memberId) : undefined
    const name = existing?.name ?? label!
    // A new identity gets the full set. A known one is only TOPPED UP to the
    // target — an identity seen in ten chapters would otherwise accumulate
    // forty references, and the ones after the first few add nothing but
    // matching cost and a centroid that drifts toward whichever chapter had
    // the most panels.
    const refLimit = existing
      ? Math.max(0, REFS_PER_IDENTITY - castRepo.listRefs(existing.id).length)
      : REFS_PER_IDENTITY
    await writeName(
      seriesSlug,
      cluster,
      name,
      existing?.description,
      existing ? 'add' : 'replace',
      existing?.id,
      refLimit,
      clusterMean,
    )
    if (existing) result.attached.push(name)
    else result.created.push(name)
  }

  log.info(
    `[Cast Enroll] ${seriesSlug} #${ctx.chapterNumber}: created ${result.created.length} ` +
      `[${result.created.join(', ')}], attached ${result.attached.length}, deferred ${result.deferred}`,
  )
  ctx.onProgress?.(clusters.length, clusters.length, `${result.created.length} new, ${result.attached.length} matched`)
}
