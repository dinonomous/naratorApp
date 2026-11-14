import { TRPCError } from '@trpc/server'
import log from '~/core/logger'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as chapterTagsRepo from '~/shared/db/repository/chapterTags'
import { renderChapterNarration } from '~/features/narration/generation/narration'
import { withUsageScope } from '~/shared/llm/usageTracker'
import { hasChapterImage } from '~/shared/media/chapterImageSource'
import { resolveChapterGroups } from '~/features/narration/enrollment/resolveGroups'
import type { StageNotice, StageRunContext } from '~/pipeline/types'
import { upsertCharacterFace } from './castRegistry'
import { loadGallery } from './faceIndex'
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
  if (!chapter || !hasChapterImage(chapter)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Chapter has no raw image' })
  }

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
  const refLimit = existing ? Math.max(0, REFS_PER_IDENTITY - castRepo.listRefs(existing.id).length) : REFS_PER_IDENTITY
  // Rivals are the OTHER enrolled members. Their centroids are already centred
  // against `gallery.mean`, which is the same `mean` used below — without a
  // gallery there are no rivals and nothing can be excluded.
  const rivals = (gallery?.entries ?? []).filter((e) => e.name.toLowerCase() !== name.toLowerCase()).map((e) => e.centroid)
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
      chapterId: chapter.id,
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

  for (const face of faceGroupsRepo.listFaces(input.groupId)) {
    // The model never overrides a person who took this name off a face; a
    // person naming the group is deciding afresh, so their word stands.
    if (by === 'model' && panelFacesRepo.isRejected(face, name)) continue
    panelFacesRepo.setName(face.id, name)
  }
  faceGroupsRepo.resolveAsNamed(input.groupId, castMemberId, by)
  return castMemberId
}

/**
 * A person named or ignored a face group from the Cast ID view: the chapter's `#N` tag for that group follows,
 * and the text is re-rendered, so the narration says what the person decided (docs/plans/desktop/18).
 */
export function syncGroupTag(groupId: number, name: string | null): void {
  const group = faceGroupsRepo.getGroup(groupId)
  if (!group) return
  const tag = chapterTagsRepo.listByChapter(group.chapterId).find((t) => t.faceGroupId === groupId)
  if (!tag) return
  chapterTagsRepo.decide(group.chapterId, tag.tag, {
    status: name ? 'named' : 'nameless',
    name,
    candidates: tag.candidates,
    evidence: tag.evidence,
    resolvedBy: 'human',
  })
  renderChapterNarration(group.chapterId)
}

export interface ResolveSummary {
  ignored: number
  /** Name questions left for a person: the run pauses after narration until they are answered. */
  asked: number
  skipped: string[]
  named: {
    name: string
    groups: number
    faces: number
    /** Not in the registry before this pass: a character the cast just gained. */
    isNew: boolean
    /** An existing member whose empty description this pass filled. */
    descriptionAdded: boolean
    description: string
  }[]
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
  const members = new Map<number, ResolveSummary['named'][number]>()
  const applied = { ignored: 0, asked: 0, skipped: [] as string[] }
  const decideTag = (tag: string, patch: Parameters<typeof chapterTagsRepo.decide>[2]) => chapterTagsRepo.decide(chapterId, tag, patch)

  for (const decision of decisions) {
    signal.throwIfAborted()
    const { tag, groupId, evidence } = decision
    if (decision.action === 'ask') {
      // A group asked about stays unresolved: the answer names it through the same path a click does.
      const candidates = decision.candidates.filter((c) => !isDescriptor(c))
      if (candidates.length === 0) {
        if (groupId !== null) faceGroupsRepo.markIgnored(groupId, 'model')
        decideTag(tag, { status: 'nameless', name: null, candidates: '[]', evidence, resolvedBy: 'model' })
        applied.ignored++
        continue
      }
      decideTag(tag, { status: 'question', name: null, candidates: JSON.stringify(candidates), evidence, resolvedBy: 'model' })
      applied.asked++
      continue
    }
    if (decision.action === 'ignore') {
      if (groupId !== null) faceGroupsRepo.markIgnored(groupId, 'model')
      decideTag(tag, { status: 'nameless', name: null, candidates: '[]', evidence, resolvedBy: 'model' })
      applied.ignored++
      continue
    }
    if (isDescriptor(decision.name)) {
      applied.skipped.push(`${tag}: "${decision.name}" is a descriptor`)
      continue
    }
    // An extra tag has no face: it names this chapter's text and nothing else.
    if (groupId === null) {
      decideTag(tag, { status: 'named', name: decision.name, candidates: '[]', evidence, resolvedBy: 'model' })
      continue
    }
    const known = castRepo.findByNameOrAlias(chapter.seriesSlug, decision.name)
    const faces = faceGroupsRepo.listFaces(groupId).length
    try {
      const memberId = await nameGroup(
        {
          groupId,
          castMemberId: known?.id,
          name: decision.name,
          description: decision.description || undefined,
        },
        'model',
      )
      const member = castRepo.getCastMember(memberId)
      decideTag(tag, { status: 'named', name: member?.name ?? decision.name, candidates: '[]', evidence, resolvedBy: 'model' })
      const description = member?.description.trim() ?? ''
      const entry = members.get(memberId)
      if (entry) {
        entry.groups++
        entry.faces += faces
      } else {
        members.set(memberId, {
          name: member?.name ?? decision.name,
          groups: 1,
          faces,
          isNew: !known,
          // upsertCharacterFace only FILLS an empty description, never overwrites.
          descriptionAdded: Boolean(known && !known.description.trim() && description),
          description,
        })
      }
    } catch (err) {
      applied.skipped.push(`${tag}: ${(err as Error).message}`)
    }
  }
  // The decisions are in: the chapter's text now says the names it can.
  renderChapterNarration(chapterId)
  return { ...applied, named: [...members.values()] }
}

/**
 * castResolve as narration's side step (pipeline/run.ts): runs the resolver on
 * the narration just written, so a character the chapter introduces is
 * enrolled without anyone pressing Auto-resolve — and the NEXT chapter's castId
 * can recognise them.
 *
 * It rides on narration rather than being a stage of its own because it needs
 * nothing later (tts and video have no bearing on who a face is) and feeds
 * nothing in this chapter. A chapter with no unresolved groups makes no model
 * call at all — `resolveChapterGroups` returns early.
 *
 * NEVER fails the narration stage: the narration is already written, and a
 * flaky resolver call must not throw it away or hold back tts and video. A
 * failure is logged and told to the person; cancellation still propagates.
 * What it did is told to the person too, as toasts (`ctx.onNotice`).
 */
export async function castResolveStage(ctx: StageRunContext): Promise<void> {
  ctx.onProgress?.(0, 1, 'naming face groups')
  let summary: ResolveSummary
  try {
    summary = await autoResolveChapter(ctx.chapterId, ctx.signal)
  } catch (err) {
    if (ctx.signal.aborted) throw err
    const message = (err as Error).message
    log.warn(`[Cast Resolve] ${ctx.seriesSlug} #${ctx.chapterNumber}: skipped, narration kept — ${message}`)
    ctx.onNotice?.([{ title: `Ch ${ctx.chapterNumber}: cast names skipped`, description: message }])
    return
  }
  const named = summary.named.map((m) => `${m.name}×${m.groups}`).join(', ') || 'none'
  log.info(
    `[Cast Resolve] ${ctx.seriesSlug} #${ctx.chapterNumber}: named ${named}; ` +
      `ignored ${summary.ignored}; skipped ${summary.skipped.length}`,
  )
  for (const s of summary.skipped) log.warn(`[Cast Resolve]   skipped ${s}`)
  ctx.onNotice?.(castNotices(ctx.chapterNumber, summary))
  if (summary.asked > 0) log.info(`[Cast Resolve] ${ctx.seriesSlug} #${ctx.chapterNumber}: ${summary.asked} name question(s) for a person`)
  ctx.onProgress?.(1, 1, `named ${summary.named.length}, ignored ${summary.ignored}`)
}

/**
 * One toast per thing a person would want to know: a character the cast
 * gained, a description filled in, and one line for the groups put on people
 * already known (one toast each would be a dozen a chapter).
 */
function castNotices(chapterNumber: number, summary: ResolveSummary): StageNotice[] {
  const notices: StageNotice[] = []
  const clip = (s: string) => (s.length > 140 ? `${s.slice(0, 137)}…` : s)
  for (const m of summary.named.filter((m) => m.isNew)) {
    notices.push({
      title: `New character: ${m.name}`,
      description:
        `${m.faces} ${m.faces === 1 ? 'face' : 'faces'} in ch ${chapterNumber}, enrolled for the chapters after it.` +
        (m.description ? ` ${clip(m.description)}` : ''),
    })
  }
  for (const m of summary.named.filter((m) => m.descriptionAdded)) {
    notices.push({ title: `Description added: ${m.name}`, description: clip(m.description) })
  }
  if (summary.asked > 0) {
    notices.push({
      title: `Ch ${chapterNumber}: ${summary.asked} name ${summary.asked === 1 ? 'question' : 'questions'}`,
      description: "Open the chapter's Narration view to answer. The run continues to voicing once they are answered.",
    })
  }
  const known = summary.named.filter((m) => !m.isNew)
  if (known.length || summary.ignored) {
    const parts = known.map((m) => `${m.name} (${m.faces} ${m.faces === 1 ? 'face' : 'faces'})`)
    if (summary.ignored) parts.push(`${summary.ignored} ignored as extras`)
    const groups = known.reduce((n, m) => n + m.groups, 0)
    notices.push({
      title: `Ch ${chapterNumber}: named ${groups} face ${groups === 1 ? 'group' : 'groups'}`,
      description: parts.join(' · '),
    })
  }
  return notices
}
