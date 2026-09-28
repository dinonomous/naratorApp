import { z } from 'zod'
import { mergeCastMembers, purgeDescriptorMembers } from './castMaintenance'
import { isDescriptor } from './prompts'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import { upsertCharacterFace } from './castRegistry'
import { autoResolveChapter, nameGroup } from './castResolve'
import { EMBEDDING_MODEL, refreshSeriesEmbeddings } from './faceEmbedding'
import { exportChapterVectors } from './exportVectors'

import { identifyPanel } from './faceMatch'
import { castIdStage, groupChapterFaces } from './castIdentify'
import { importFile, deleteAsset, resolvePath } from '~/shared/storage'
import { mediaUrlOrNull, panelUrl } from '~/shared/storage/server'
import type { CastMember } from '~/shared/db/schema'

/**
 * The shape the characters UI needs, and deliberately NOT the raw row.
 *
 * `centroid`/`centroidMean` are stripped: they are 512 float32s each, so
 * sending them serialises ~4KB of vector per member to a renderer that can do
 * nothing with the numbers — only with whether they exist. `inGallery` carries
 * the one fact that matters (this member can actually be matched against), and
 * `refCount` is what makes the page diagnosable: a member with no references and
 * a descriptor name is exactly the junk that needs removing.
 */
function toView(c: CastMember) {
  const { centroid, centroidMean, ...rest } = c
  return {
    ...rest,
    referenceUrl: mediaUrlOrNull(castRepo.getPrimaryRef(c.id)?.assetId),
    aliases: castRepo.aliasesOf(c),
    refCount: castRepo.listRefs(c.id).length,
    /** Has a usable centroid, so `loadGallery` will actually match against it. */
    inGallery: Boolean(centroid && centroidMean && c.embeddingModel),
    /** True when the name reads as a description, not a person. */
    looksLikeDescriptor: isDescriptor(c.name),
  }
}

const withUrl = (c: CastMember) => toView(c)

function requireCharacter(id: number) {
  const character = castRepo.getCastMember(id)
  if (!character) throw new TRPCError({ code: 'NOT_FOUND', message: `No such character: ${id}` })
  return character
}

/**
 * Face groups: the chapter workspace resolves a whole identity at once.
 *
 * `castId` clusters a chapter's unnamed faces; these procedures are what turns
 * a cluster into a cast member. Naming a GROUP, not a face, is the point — the
 * evidence is every panel the person appears in.
 */
const groupsRouter = router({
  list: publicProcedure.input(z.number()).query(({ input: chapterId }) => {
    const panels = panelsRepo.listPanelsByChapter(chapterId)
    const byPanelId = new Map(panels.map((p) => [p.id, p]))
    const facesByPanel = panelFacesRepo.listByPanelIds(panels.map((p) => p.id))
    const narration = new Map(
      narrationResultsRepo.listLatestNarrationResultsByChapter(chapterId).map((n) => [n.panelIndex, n.text]),
    )
    const vision = new Map(
      visionResultsRepo.listLatestVisionResultsByChapter(chapterId).map((v) => [v.panelIndex, v.scene]),
    )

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
        castMemberName: group.castMemberId ? castRepo.getCastMember(group.castMemberId)?.name ?? null : null,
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
    .mutation(async ({ input }) => withUrl(requireCharacter(await nameGroup(input, 'human')))),

  /** The model names every unresolved group — see `autoResolveChapter` in ./castResolve. */
  autoResolve: publicProcedure
    .input(z.number())
    .mutation(({ input: chapterId }) => autoResolveChapter(chapterId, new AbortController().signal)),

  /** Scenery: a background face nobody names. A normal, correct answer. */
  ignore: publicProcedure.input(z.number()).mutation(({ input: groupId }) => {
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
    .mutation(({ input }) => exportChapterVectors(input.chapterId, input.margins, EMBEDDING_MODEL)),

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
    groupChapterFaces(
      chapter.seriesSlug,
      chapterId,
      chapter.chapterNumber,
      panelsRepo.listPanelsByChapter(chapterId).map((p) => p.id),
    )
    return true
  }),
})

export const charactersRouter = router({
  // `referenceImagePath` is the create-from-a-face-bbox-crop flow:
  // the renderer already has a cropped image on disk by the time this is called,
  // same as files.import.
  create: publicProcedure
    .input(
      z.object({
        seriesSlug: z.string(),
        name: z.string(),
        description: z.string().optional(),
        referenceImagePath: z.string().optional(),
      }),
    )
    .mutation(async ({ input: { referenceImagePath, ...values } }) => {
      const character = castRepo.insertCastMember(values)
      if (referenceImagePath) {
        const asset = await importFile(referenceImagePath)
        castRepo.insertRef({
          castMemberId: character.id,
          assetId: asset.id,
          label: 'face',
        })
      }
      return withUrl(character)
    }),

  // Drags-a-box-on-the-raw-image flow: crops a face out of the chapter's raw
  // image, resizes to a square reference, and upserts the character by name.
  //
  // `mode` passes straight through to `upsertCharacterFace` (see its docs):
  // 'replace' (default) for drawing a fresh character, 'add' for tagging
  // another reference onto one that already exists — the renderer's
  // FaceTagMenu is what picks between the two, by asking the user first.
  createFromChapterBbox: publicProcedure
    .input(
      z.object({
        seriesSlug: z.string(),
        chapterId: z.number(),
        name: z.string(),
        description: z.string().optional(),
        bbox: z.object({ x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() }),
        mode: z.enum(['replace', 'add']).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const chapter = chaptersRepo.getChapter(input.chapterId)
      if (!chapter?.rawImageAssetId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Chapter has no raw image' })
      }
      const rawImagePath = resolvePath(chapter.rawImageAssetId)
      if (!rawImagePath) throw new TRPCError({ code: 'NOT_FOUND', message: 'Raw image asset missing on disk' })

      return withUrl(
        await upsertCharacterFace({
          seriesSlug: input.seriesSlug,
          rawImagePath,
          bbox: input.bbox,
          name: input.name,
          description: input.description,
          mode: input.mode,
          chapterNumber: chapter.chapterNumber,
        }),
      )
    }),

  // Add another reference image to an existing character (front/side/expression/…).
  // Mirrors upsertCharacterFace's 'add' path: null the cached centroid (the
  // corpus it was centred against just grew) and re-embed, best-effort.
  addReference: publicProcedure
    .input(z.object({ characterId: z.number(), sourcePath: z.string(), label: z.string().optional() }))
    .mutation(async ({ input }) => {
      const character = requireCharacter(input.characterId)
      const asset = await importFile(input.sourcePath)
      const ref = castRepo.insertRef({
        castMemberId: input.characterId,
        assetId: asset.id,
        label: input.label ?? '',
      })
      castRepo.updateCastMember(character.id, { centroid: null, centroidMean: null, embeddingModel: null })
      try {
        await refreshSeriesEmbeddings(character.seriesSlug)
      } catch (err) {
        console.warn(`[Cast] Face embeddings not updated: ${(err as Error).message}`)
      }
      return { ...ref, url: mediaUrlOrNull(ref.assetId) }
    }),

  // The reference gallery for one character — the characters page shows only
  // the primary ref (toView); this is what a per-character gallery view needs.
  listReferences: publicProcedure.input(z.number()).query(({ input: characterId }) =>
    castRepo.listRefs(characterId).map((r) => ({ ...r, url: mediaUrlOrNull(r.assetId) })),
  ),

  // Undo for addReference / the destructive delete a bad reference needs.
  // Same centroid-invalidate-and-reembed as addReference, since the corpus
  // shrank; best-effort for the same reason (missing encoder must not block a
  // delete that otherwise succeeded).
  removeReference: publicProcedure.input(z.number()).mutation(async ({ input: refId }) => {
    const ref = castRepo.getRef(refId)
    if (!ref) throw new TRPCError({ code: 'NOT_FOUND', message: `No such reference: ${refId}` })
    const character = requireCharacter(ref.castMemberId)
    castRepo.deleteRef(refId)
    await deleteAsset(ref.assetId)
    castRepo.updateCastMember(character.id, { centroid: null, centroidMean: null, embeddingModel: null })
    try {
      await refreshSeriesEmbeddings(character.seriesSlug)
    } catch (err) {
      console.warn(`[Cast] Face embeddings not updated: ${(err as Error).message}`)
    }
    return true
  }),

  // Backfills vectors for references enrolled before embeddings existed, and
  // re-derives every centroid. Idempotent; safe to hit repeatedly.
  refreshEmbeddings: publicProcedure
    .input(z.string())
    .mutation(({ input: seriesSlug }) => refreshSeriesEmbeddings(seriesSlug)),

  // Detect + identify every face in one panel. Throws rather than returning an
  // empty list when the gallery isn't usable, so "no faces here" can't be
  // confused with "nothing to match against".
  identifyPanel: publicProcedure
    .input(z.number())
    .query(({ input: panelId }) => identifyPanel(panelId)),

  // Re-run identification for one chapter on its own, without dragging the rest
  // of the pipeline along. The cast grows as later chapters are narrated, so a
  // chapter identified early is worth redoing once more of the cast exists —
  // and pipeline.run(fromStage) would re-run narration/tts/video too.
  identifyChapter: publicProcedure
    .input(z.number())
    .mutation(async ({ input: chapterId }) => {
      const chapter = chaptersRepo.getChapter(chapterId)
      if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${chapterId}` })
      await castIdStage({
        chapterId,
        seriesSlug: chapter.seriesSlug,
        chapterNumber: chapter.chapterNumber,
        signal: new AbortController().signal,
      })
      return { ok: true }
    }),

  groups: groupsRouter,

  // Click-to-correct for a face the castId stage already detected: the box is
  // castId's own (panel-crop-relative) coordinates, shifted back into the
  // chapter's raw-image space and run through the same upsertCharacterFace path
  // createFromChapterBbox uses. This is now the ONLY way to tag a character
  // from the renderer — the old "draw a box on the raw image" flow is gone,
  // since castId already finds every face; re-drawing one by hand was
  // redundant. `panel_faces.name` is updated in the same call, so the box
  // renders as confirmed immediately, without waiting for castId to re-run.
  assignDetectedFace: publicProcedure
    .input(
      z.object({
        faceId: z.number(),
        name: z.string(),
        description: z.string().optional(),
        mode: z.enum(['replace', 'add']).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const face = panelFacesRepo.getById(input.faceId)
      if (!face) throw new TRPCError({ code: 'NOT_FOUND', message: `No such detected face: ${input.faceId}` })
      const panel = panelsRepo.getPanel(face.panelId)
      if (!panel) throw new TRPCError({ code: 'NOT_FOUND', message: `No such panel: ${face.panelId}` })
      const chapter = chaptersRepo.getChapter(panel.chapterId)
      if (!chapter?.rawImageAssetId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Chapter has no raw image' })
      }
      const rawImagePath = resolvePath(chapter.rawImageAssetId)
      if (!rawImagePath) throw new TRPCError({ code: 'NOT_FOUND', message: 'Raw image asset missing on disk' })

      // panel_faces coordinates are relative to the panel crop (see
      // schema.ts's panelFaces doc comment); shift by the panel's own offset
      // in the raw image to get the space upsertCharacterFace expects.
      const bx1 = panel.bboxX1 ?? 0
      const by1 = panel.bboxY1 ?? 0

      const member = await upsertCharacterFace({
        seriesSlug: chapter.seriesSlug,
        rawImagePath,
        bbox: { x1: bx1 + face.x1, y1: by1 + face.y1, x2: bx1 + face.x2, y2: by1 + face.y2 },
        name: input.name,
        description: input.description,
        mode: input.mode,
        chapterNumber: chapter.chapterNumber,
      })

      panelFacesRepo.setName(input.faceId, input.name)
      return withUrl(member)
    }),

  /**
   * Clears the name off a detected face — the undo for a wrong tag, reached
   * from the same popup that set it.
   *
   * Label only. The reference that tagging enrolled into the character's
   * gallery stays; remove it from the characters page if it was a bad crop.
   */
  unassignDetectedFace: publicProcedure.input(z.number()).mutation(({ input: faceId }) => {
    if (!panelFacesRepo.getById(faceId)) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `No such detected face: ${faceId}` })
    }
    panelFacesRepo.setName(faceId, null)
    return true
  }),

  list: publicProcedure
    .input(z.string())
    .query(({ input }) => castRepo.listCastMembersBySeries(input).map(toView)),

  /** Registry-wide health for the characters page header. */
  registryStats: publicProcedure.input(z.string()).query(({ input }) => {
    const members = castRepo.listCastMembersBySeries(input)
    return {
      total: members.length,
      inGallery: members.filter((m) => m.centroid && m.centroidMean && m.embeddingModel).length,
      descriptors: members.filter((m) => isDescriptor(m.name)).length,
      unnamedFaces: panelFacesRepo.countUnnamedFaces(input),
    }
  }),

  get: publicProcedure.input(z.number()).query(({ input }) => withUrl(requireCharacter(input))),

  update: publicProcedure
    .input(
      z.object({
        id: z.number(),
        name: z.string().optional(),
        description: z.string().optional(),
        /** Replaces the alias list wholesale; the UI edits it as one field. */
        aliases: z.array(z.string()).optional(),
      }),
    )
    .mutation(({ input: { id, aliases, ...values } }) => {
      requireCharacter(id)
      const patch = aliases
        ? { ...values, aliases: JSON.stringify([...new Set(aliases.map((a) => a.trim()).filter(Boolean))]) }
        : values
      return withUrl(castRepo.updateCastMember(id, patch)!)
    }),

  remove: publicProcedure.input(z.number()).mutation(async ({ input: id }) => {
    const character = requireCharacter(id)
    // Clear the name off their detected faces too. Without this the member is
    // gone but the faces still claim to be them, and `groupChapterFaces` only
    // considers faces where `name IS NULL` — so they can never be re-grouped or
    // re-resolved. Measured: a delete-and-re-resolve cycle silently dropped a
    // chapter from 41 groups to 26, and each cycle stranded more.
    panelFacesRepo.renameAcrossSeries(character.seriesSlug, character.name, null)
    // Delete the referencing rows before the assets they point to — deleting
    // an asset while a cast_member_refs row still FKs into it would violate
    // the constraint.
    const assetIds = castRepo.listRefs(id).map((r) => r.assetId)
    castRepo.deleteRefsByCastMember(id)
    castRepo.deleteCastMember(id)
    for (const assetId of assetIds) await deleteAsset(assetId)
    return true
  }),

  removeAll: publicProcedure.input(z.string()).mutation(async ({ input: seriesSlug }) => {
    const characters = castRepo.listCastMembersBySeries(seriesSlug)
    for (const character of characters) {
      panelFacesRepo.renameAcrossSeries(seriesSlug, character.name, null)
      const assetIds = castRepo.listRefs(character.id).map((r) => r.assetId)
      castRepo.deleteRefsByCastMember(character.id)
      castRepo.deleteCastMember(character.id)
      for (const assetId of assetIds) await deleteAsset(assetId)
    }
    return true
  }),

  // --- registry repair (main/features/cast/castMaintenance.ts) --------------

  /** Descriptor entries that would be purged. Read-only — nothing is deleted. */
  descriptorCandidates: publicProcedure
    .input(z.string())
    .query(({ input }) => purgeDescriptorMembers(input, true)),

  purgeDescriptors: publicProcedure
    .input(z.object({ seriesSlug: z.string(), confirm: z.literal(true) }))
    .mutation(({ input }) => purgeDescriptorMembers(input.seriesSlug)),

  /** Folds `loserId` into `winnerId`, keeping the loser's name as an alias. */
  merge: publicProcedure
    .input(z.object({ seriesSlug: z.string(), winnerId: z.number(), loserId: z.number() }))
    .mutation(({ input }) => mergeCastMembers(input.seriesSlug, input.winnerId, input.loserId)),
})
