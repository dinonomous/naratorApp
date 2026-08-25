import { z } from 'zod'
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
import { importFile, deleteAsset, resolvePath } from '~/shared/storage'
import { mediaUrlOrNull } from '~/shared/storage/server'
import type { CastMember } from '~/shared/db/schema'

/** Attaches the primary reference image's resolved URL — same pattern as files.ts's `withUrl`. */
const withUrl = (c: CastMember) => ({
  ...c,
  referenceUrl: mediaUrlOrNull(castRepo.getPrimaryRef(c.id)?.assetId),
})

function requireCharacter(id: number) {
  const character = castRepo.getCastMember(id)
  if (!character) throw new TRPCError({ code: 'NOT_FOUND', message: `No such character: ${id}` })
  return character
}

export const charactersRouter = router({
  // `referenceImagePath` mirrors Python's "create from a face bbox crop" flow —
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
  // image, resizes to a square reference, and upserts the character by name —
  // mirrors Python's `crop_face_base64_from_chapter` + `upsert_character()`.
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

  list: publicProcedure
    .input(z.string())
    .query(({ input }) => castRepo.listCastMembersBySeries(input).map(withUrl)),

  get: publicProcedure.input(z.number()).query(({ input }) => withUrl(requireCharacter(input))),

  update: publicProcedure
    .input(z.object({ id: z.number(), name: z.string().optional(), description: z.string().optional() }))
    .mutation(({ input: { id, ...values } }) => {
      requireCharacter(id)
      return withUrl(castRepo.updateCastMember(id, values)!)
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
})
