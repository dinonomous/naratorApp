import { z } from 'zod'
import { mergeCastMembers, purgeDescriptorMembers } from './castMaintenance'
import { isDescriptor } from './prompts'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import { upsertCharacterFace } from './castRegistry'
import { refreshSeriesEmbeddings } from './faceEmbedding'
import { identifyPanel } from './faceMatch'
import { castIdStage } from './castIdentify'
import { castEnrollStage } from './castVerify'
import { importFile, deleteAsset, resolvePath } from '~/shared/storage'
import { mediaUrlOrNull } from '~/shared/storage/server'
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
  addReference: publicProcedure
    .input(z.object({ characterId: z.number(), sourcePath: z.string(), label: z.string().optional() }))
    .mutation(async ({ input }) => {
      requireCharacter(input.characterId)
      const asset = await importFile(input.sourcePath)
      return castRepo.insertRef({
        castMemberId: input.characterId,
        assetId: asset.id,
        label: input.label ?? '',
      })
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

  /**
   * Run enrolment for one chapter on its own.
   *
   * Enrolment normally rides on the tail of narration (see narrationThenEnroll
   * in pipeline/run.ts), which is right for a pipeline run but wrong for every
   * other case: correcting a few faces by hand, or re-enrolling after castId
   * re-ran against a grown gallery, should not cost another full narration
   * pass. It reads narration_results, so the chapter must already be narrated.
   */
  enrollChapter: publicProcedure
    .input(z.number())
    .mutation(async ({ input: chapterId }) => {
      const chapter = chaptersRepo.getChapter(chapterId)
      if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${chapterId}` })
      await castEnrollStage({
        chapterId,
        seriesSlug: chapter.seriesSlug,
        chapterNumber: chapter.chapterNumber,
        signal: new AbortController().signal,
      })
      return { ok: true }
    }),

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
    requireCharacter(id)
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
