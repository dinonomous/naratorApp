import { TRPCError } from '@trpc/server'
import log from '~/core/logger'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import { withUsageScope } from '~/shared/llm/usageTracker'
import { resolvePath } from '~/shared/storage'
import { resolveChapterGroups } from '~/features/narration/enrollment/resolveGroups'
import type { StageRunContext } from '~/pipeline/types'
import { upsertCharacterFace } from './castRegistry'
import { loadGallery } from './faceMatch'
import { admissibleRefs, centroidOf, fromBlob, meanVector, pickReferenceFaces, REFS_PER_IDENTITY } from './faceVector'
import { isDescriptor } from './prompts'

/**
 * Attaches a group to a cast member, creating it when only a name is given.
 * Returns the member's id.
 *
 * The ONE naming path: `groups.name` (a human clicking), `groups.autoResolve`
 * (the model, on demand) and the `castResolve` stage all land here, so a
 * model-written member is built exactly like a hand-written one and only
 * `resolvedBy` records which it was.
 *
 * References are admitted by `admissibleRefs` (does this face look more like
 * this identity than like anyone else already enrolled?) and then chosen for
 * SPREAD by `pickReferenceFaces`. A group is admitted at `groupSim`, which is
 * looser than a reference may be, and a wrong reference poisons the centroid
 * permanently.
 */
export async function nameGroup(
  input: { groupId: number; castMemberId?: number; name?: string; description?: string },
  by: 'human' | 'model',
): Promise<number> {
  const group = faceGroupsRepo.getGroup(input.groupId)
  if (!group) throw new TRPCError({ code: 'NOT_FOUND', message: `No such face group: ${input.groupId}` })
  const chapter = chaptersRepo.getChapter(group.chapterId)
  if (!chapter?.rawImageAssetId) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Chapter has no raw image' })
  }
  const rawImagePath = resolvePath(chapter.rawImageAssetId)
  if (!rawImagePath) throw new TRPCError({ code: 'NOT_FOUND', message: 'Raw image asset missing on disk' })

  const existing = input.castMemberId ? castRepo.getCastMember(input.castMemberId) : undefined
  if (input.castMemberId && !existing) {
    throw new TRPCError({ code: 'NOT_FOUND', message: `No such character: ${input.castMemberId}` })
  }
  const name = existing?.name ?? input.name?.trim()
  if (!name) throw new TRPCError({ code: 'BAD_REQUEST', message: 'A group needs a name or a cast member' })

  const faces = faceGroupsRepo.listFaces(input.groupId).filter((f) => f.embedding)
  if (faces.length === 0) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Group has no embedded faces' })

  const vectorOf = (f: (typeof faces)[number]) => fromBlob(f.embedding as Buffer)
  const gallery = loadGallery(chapter.seriesSlug)
  const mean = gallery?.mean ?? meanVector(faces.map(vectorOf))
  // A known identity is topped up, not re-enrolled: ten chapters of a character
  // would otherwise accumulate forty references.
  const refLimit = existing
    ? Math.max(0, REFS_PER_IDENTITY - castRepo.listRefs(existing.id).length)
    : REFS_PER_IDENTITY
  // Rivals are the OTHER enrolled members. Their centroids are already centred
  // against `gallery.mean`, which is the same `mean` used below — without a
  // gallery there are no rivals and nothing can be excluded.
  const rivals = (gallery?.entries ?? [])
    .filter((e) => e.name.toLowerCase() !== name.toLowerCase())
    .map((e) => e.centroid)
  const trusted = admissibleRefs(faces, vectorOf, centroidOf(faces.map(vectorOf), mean), rivals, mean)

  const panelIndexOf = new Map(panelsRepo.listPanelsByChapter(group.chapterId).map((p) => [p.id, p.panelIndex]))
  const firstSeenPanel = Math.min(...faces.map((f) => panelIndexOf.get(f.panelId) ?? 0))

  let castMemberId = existing?.id
  for (const face of pickReferenceFaces(trusted, (f) => f, vectorOf, mean, refLimit)) {
    const panel = panelsRepo.getPanel(face.panelId)
    if (!panel) continue
    const bx1 = panel.bboxX1 ?? 0
    const by1 = panel.bboxY1 ?? 0
    const member = await upsertCharacterFace({
      seriesSlug: chapter.seriesSlug,
      rawImagePath,
      bbox: { x1: bx1 + face.x1, y1: by1 + face.y1, x2: bx1 + face.x2, y2: by1 + face.y2 },
      name,
      description: input.description,
      // Deliberate write, human or model — see upsertCharacterFace's mode note.
      mode: 'add',
      castMemberId,
      chapterNumber: chapter.chapterNumber,
      firstSeenChapter: chapter.chapterNumber,
      firstSeenPanel,
    })
    castMemberId = member.id
  }
  if (!castMemberId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'No usable reference crop in this group' })

  for (const face of faceGroupsRepo.listFaces(input.groupId)) panelFacesRepo.setName(face.id, name)
  faceGroupsRepo.resolveAsNamed(input.groupId, castMemberId, by)
  return castMemberId
}

export interface ResolveSummary {
  ignored: number
  skipped: string[]
  named: { name: string; groups: number }[]
}

/**
 * Asks the model to name every unresolved group in one text-only call, then
 * applies its answer through `nameGroup` — the path a human click takes.
 *
 * The descriptor guard lives HERE, not in the resolver, because it is a
 * registry rule: a descriptor never becomes an identity (see isDescriptor —
 * every junk entry in the live registry got there this way).
 *
 * Whether a name is NEW or already enrolled is decided here too, by
 * `findByNameOrAlias` — never by the model. It only sees a list of names and
 * gets that wrong: asked for an attach-or-create action against an empty
 * registry it answered "attach" for every name, and the guard rejected all of
 * them. The registry is the authority on its own contents.
 *
 * A group that fails a guard is left UNRESOLVED rather than ignored: the
 * model was wrong about it, which is not evidence that it is scenery.
 */
export async function autoResolveChapter(chapterId: number, signal: AbortSignal): Promise<ResolveSummary> {
  const chapter = chaptersRepo.getChapter(chapterId)
  if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${chapterId}` })

  const decisions = await withUsageScope(
    { seriesSlug: chapter.seriesSlug, chapterNumber: chapter.chapterNumber, stage: 'castResolve' },
    () => resolveChapterGroups(chapterId, chapter.seriesSlug, signal),
  )
  // People, not groups: several groups of one person collapse onto one
  // member, so counting decisions would report "8 Morganas".
  const members = new Map<number, { name: string; groups: number }>()
  const applied = { ignored: 0, skipped: [] as string[] }

  for (const decision of decisions) {
    if (signal.aborted) throw new Error('cancelled')
    if (decision.action === 'ignore') {
      faceGroupsRepo.markIgnored(decision.groupId, 'model')
      applied.ignored++
      continue
    }
    if (isDescriptor(decision.name)) {
      applied.skipped.push(`${decision.groupId}: "${decision.name}" is a descriptor`)
      continue
    }
    const known = castRepo.findByNameOrAlias(chapter.seriesSlug, decision.name)
    try {
      const memberId = await nameGroup(
        {
          groupId: decision.groupId,
          castMemberId: known?.id,
          name: decision.name,
          description: decision.description || undefined,
        },
        'model',
      )
      const entry = members.get(memberId)
      if (entry) entry.groups++
      else members.set(memberId, { name: castRepo.getCastMember(memberId)?.name ?? decision.name, groups: 1 })
    } catch (err) {
      applied.skipped.push(`${decision.groupId}: ${(err as Error).message}`)
    }
  }
  return { ...applied, named: [...members.values()] }
}

/**
 * The `castResolve` stage: runs the resolver after narration, so a character a
 * chapter introduces is enrolled without anyone pressing Auto-resolve — and the
 * NEXT chapter's castId can recognise them.
 *
 * Last in STAGE_ORDER, not straight after narration: nothing in this chapter
 * consumes it (its reader is the next chapter's castId), so a flaky resolver
 * call must not hold back tts and video. A chapter with no unresolved groups
 * makes no model call at all — `resolveChapterGroups` returns early.
 */
export async function castResolveStage(ctx: StageRunContext): Promise<void> {
  ctx.onProgress?.(0, 1, 'naming face groups')
  const summary = await autoResolveChapter(ctx.chapterId, ctx.signal)
  const named = summary.named.map((m) => `${m.name}×${m.groups}`).join(', ') || 'none'
  log.info(
    `[Cast Resolve Stage] ${ctx.seriesSlug} #${ctx.chapterNumber}: named ${named}; ` +
      `ignored ${summary.ignored}; skipped ${summary.skipped.length}`,
  )
  for (const s of summary.skipped) log.warn(`[Cast Resolve Stage]   skipped ${s}`)
  ctx.onProgress?.(1, 1, `named ${summary.named.length}, ignored ${summary.ignored}`)
}
