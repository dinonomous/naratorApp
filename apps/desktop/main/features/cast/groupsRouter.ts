import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import { panelUrl } from '~/shared/storage/server'
import * as castRepo from '~/shared/db/repository/castMembers'
import { runInOrder } from '~/shared/seriesQueue'
import { assertGroupNotResolving, autoResolveChapter, hasResolvingGroupInChapter, nameGroup } from './castResolve'
import { exportChapterVectors } from './exportVectors'
import { groupChapterFaces } from './castIdentify'
import { embeddingModel } from './faceEmbedding'
import { requireCharacter, withUrl } from './castView'

/**
 * Face groups: the chapter workspace resolves a whole identity at once.
 *
 * `castId` clusters a chapter's unnamed faces; these procedures are what turns
 * a cluster into a cast member. Naming a GROUP, not a face, is the point — the
 * evidence is every panel the person appears in.
 */
export const groupsRouter = router({
  list: publicProcedure.input(z.number()).query(({ input: chapterId }) => {
    const panels = panelsRepo.listPanelsByChapter(chapterId)
    const byPanelId = new Map(panels.map((p) => [p.id, p]))
    const facesByPanel = panelFacesRepo.listByPanelIds(panels.map((p) => p.id))
    const narration = new Map(
      narrationResultsRepo.listLatestNarrationResultsByChapter(chapterId, DEFAULT_LANGUAGE).map((n) => [n.panelIndex, n.text]),
    )
    const vision = new Map(visionResultsRepo.listLatestVisionResultsByChapter(chapterId).map((v) => [v.panelIndex, v.scene]))

    return faceGroupsRepo.listByChapter(chapterId).map(({ group, faces }) => {
      const panelIds = new Set(faces.map((f) => f.panelId))
      const ownFaceIds = new Set(faces.map((f) => f.id))
      const coPresent = new Set<string>()
      for (const panelId of panelIds) {
        for (const other of facesByPanel.get(panelId) ?? []) {
          if (!ownFaceIds.has(other.id) && other.name) coPresent.add(other.name)
        }
      }

      const appearances = faces
        .map((face) => {
          const panel = byPanelId.get(face.panelId)
          if (!panel) return null
          // One face in the panel means the narration refers to this person
          // unambiguously — the panel worth reading to name them.
          const solo = (facesByPanel.get(panel.id) ?? []).length === 1
          return {
            faceId: face.id,
            box: { x1: face.x1, y1: face.y1, x2: face.x2, y2: face.y2 },
            panelId: panel.id,
            panelIndex: panel.panelIndex,
            imageUrl: panelUrl(panel),
            panelWidth: (panel.bboxX2 ?? 0) - (panel.bboxX1 ?? 0),
            panelHeight: (panel.bboxY2 ?? 0) - (panel.bboxY1 ?? 0),
            solo,
            narration: narration.get(panel.panelIndex) ?? null,
            scene: vision.get(panel.panelIndex) ?? null,
          }
        })
        .filter((a): a is NonNullable<typeof a> => a !== null)
        .sort((a, b) => a.panelIndex - b.panelIndex)

      return {
        id: group.id,
        status: group.status,
        resolvedBy: group.resolvedBy,
        castMemberId: group.castMemberId,
        castMemberName: group.castMemberId ? (castRepo.getCastMember(group.castMemberId)?.name ?? null) : null,
        simThreshold: group.simThreshold,
        faceCount: faces.length,
        hasSoloPanel: appearances.some((a) => a.solo),
        coPresent: [...coPresent],
        appearances,
      }
    })
  }),

  /** Ungrouped unnamed faces — castId has not run since a panel's bbox moved. */
  staleCount: publicProcedure.input(z.number()).query(({ input: chapterId }) => ({
    ungrouped: faceGroupsRepo.countUngroupedFaces(chapterId),
  })),

  name: publicProcedure
    .input(
      z.object({
        groupId: z.number(),
        castMemberId: z.number().optional(),
        name: z.string().optional(),
        description: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const memberId = await nameGroup(input, 'human')
      return withUrl(requireCharacter(memberId))
    }),

  /** The model names every unresolved group — see `autoResolveChapter` in ./castResolve. */
  autoResolve: publicProcedure.input(z.number()).mutation(({ input: chapterId }) => {
    const chapter = chaptersRepo.getChapter(chapterId)
    if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${chapterId}` })
    return runInOrder(`${chapter.seriesSlug}:narration`, () => autoResolveChapter(chapterId, new AbortController().signal))
  }),

  /** Scenery: a background face nobody names. A normal, correct answer. */
  ignore: publicProcedure.input(z.number()).mutation(({ input: groupId }) => {
    assertGroupNotResolving(groupId)
    if (!faceGroupsRepo.getGroup(groupId)) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `No such face group: ${groupId}` })
    }
    faceGroupsRepo.markIgnored(groupId, 'human')
    return true
  }),

  /**
   * Dev tool: dumps this chapter's face vectors at several crop margins to
   * `tools/evals/<slug>-ch<n>-vectors.json`. Read-only on the app's own data.
   *
   * Lives here because ONNX is built against Electron's ABI, so the offline
   * evals cannot embed anything themselves. See features/cast/exportVectors.ts.
   */
  exportVectors: publicProcedure
    .input(
      z.object({
        chapterId: z.number(),
        margins: z.array(z.number()).min(1).default([0.15, 0.28, 0.45]),
      }),
    )
    .mutation(({ input }) => exportChapterVectors(input.chapterId, input.margins, embeddingModel())),

  /** Undo for an ignore — puts the group back in the unresolved queue. */
  reopen: publicProcedure.input(z.number()).mutation(({ input: groupId }) => {
    const group = faceGroupsRepo.getGroup(groupId)
    if (!group) throw new TRPCError({ code: 'NOT_FOUND', message: `No such face group: ${groupId}` })
    if (group.status !== 'ignored') {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only an ignored group can be reopened' })
    }
    faceGroupsRepo.reopen(groupId)
    return true
  }),

  /** Re-clusters on the cached vectors — no detection, no encoder. */
  regroup: publicProcedure.input(z.number()).mutation(({ input: chapterId }) => {
    const chapter = chaptersRepo.getChapter(chapterId)
    if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${chapterId}` })
    if (hasResolvingGroupInChapter(chapterId)) {
      throw new TRPCError({ code: 'CONFLICT', message: 'A cast-resolve pass is naming this chapter’s groups; try again in a moment.' })
    }
    groupChapterFaces(
      chapter.seriesSlug,
      chapterId,
      chapter.chapterNumber,
      panelsRepo.listPanelsByChapter(chapterId).map((p) => p.id),
    )
    return true
  }),
})
