import { z } from 'zod'
import { router, publicProcedure } from '~/trpc/trpc'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import { mediaUrlOrNull } from '~/shared/storage/server'
import { mergeCastMembers, purgeDescriptorMembers } from './castMaintenance'
import {
  addReference,
  assignDetectedFace,
  createCharacter,
  createCharacterFromChapterBbox,
  identifyChapter,
  reidentifySeries,
  removeAllCharacters,
  removeCharacter,
  removeReference,
  suspectReferences,
  unassignDetectedFace,
} from './castFaces'
import { requireCharacter, toView, withUrl } from './castView'
import { identifyPanel, rankCastForFaces } from './faceMatch'
import { faceModelStatus, refreshSeriesEmbeddings } from './faceEmbedding'
import { groupsRouter } from './groupsRouter'
import { isDescriptor } from './prompts'

const bbox = z.object({ x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() })

/** Thin on purpose: input validation and output shape only. The logic is castFaces.ts / castMaintenance.ts. */
export const charactersRouter = router({
  // `referenceImagePath` is the create-from-a-face-bbox-crop flow: the renderer already has a cropped image on
  // disk by the time this is called, same as files.import.
  create: publicProcedure
    .input(
      z.object({
        seriesSlug: z.string(),
        name: z.string(),
        description: z.string().optional(),
        referenceImagePath: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => withUrl(await createCharacter(input))),

  createFromChapterBbox: publicProcedure
    .input(
      z.object({
        seriesSlug: z.string(),
        chapterId: z.number(),
        name: z.string(),
        description: z.string().optional(),
        bbox,
        mode: z.enum(['replace', 'add']).optional(),
      }),
    )
    .mutation(async ({ input }) => withUrl(await createCharacterFromChapterBbox(input))),

  addReference: publicProcedure
    .input(z.object({ characterId: z.number(), sourcePath: z.string(), label: z.string().optional() }))
    .mutation(({ input }) => addReference(input)),

  // The reference gallery for one character — the characters page shows only the primary ref (toView).
  listReferences: publicProcedure
    .input(z.number())
    .query(({ input: characterId }) => castRepo.listRefs(characterId).map((r) => ({ ...r, url: mediaUrlOrNull(r.assetId) }))),

  removeReference: publicProcedure.input(z.number()).mutation(({ input: refId }) => removeReference(refId)),

  // Backfills vectors for references enrolled before embeddings existed, and re-derives every centroid.
  // Idempotent; safe to hit repeatedly.
  refreshEmbeddings: publicProcedure.input(z.string()).mutation(({ input: seriesSlug }) => refreshSeriesEmbeddings(seriesSlug)),

  // The face model the series' vectors are from: members to re-encode, and chapters left on an older model.
  faceModel: publicProcedure.input(z.string()).query(({ input: seriesSlug }) => faceModelStatus(seriesSlug)),

  // Detect + identify every face in one panel. Throws rather than returning an empty list when the gallery
  // isn't usable, so "no faces here" can't be confused with "nothing to match against".
  identifyPanel: publicProcedure.input(z.number()).query(({ input: panelId }) => identifyPanel(panelId)),

  identifyChapter: publicProcedure.input(z.number()).mutation(({ input: chapterId }) => identifyChapter(chapterId)),

  // The tag picker's order: cast member ids, best match first, for one face or a face group's faces. Empty when
  // there is nothing to rank against, so the picker falls back to its own order rather than erroring.
  rankForFaces: publicProcedure
    .input(z.object({ faceIds: z.array(z.number().int()).min(1).max(1000) }))
    .query(({ input }) => rankCastForFaces(input.faceIds)),

  reidentifySeries: publicProcedure.input(z.string()).mutation(({ input: seriesSlug }) => reidentifySeries(seriesSlug)),

  groups: groupsRouter,

  assignDetectedFace: publicProcedure
    .input(
      z.object({
        faceId: z.number(),
        name: z.string(),
        description: z.string().optional(),
        mode: z.enum(['replace', 'add']).optional(),
      }),
    )
    .mutation(async ({ input }) => withUrl(await assignDetectedFace(input))),

  unassignDetectedFace: publicProcedure.input(z.number()).mutation(({ input: faceId }) => unassignDetectedFace(faceId)),

  list: publicProcedure.input(z.string()).query(({ input }) => castRepo.listCastMembersBySeries(input).map(toView)),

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

  suspectReferences: publicProcedure.input(z.string()).query(({ input: seriesSlug }) => suspectReferences(seriesSlug)),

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
      const before = requireCharacter(id)
      // panel_faces name a member by text: a rename relabels the series' faces, or the member loses them.
      const renamed = values.name?.trim()
      if (renamed && renamed.toLowerCase() !== before.name.toLowerCase())
        panelFacesRepo.renameAcrossSeries(before.seriesSlug, before.name, renamed)
      const patch = aliases ? { ...values, aliases: JSON.stringify([...new Set(aliases.map((a) => a.trim()).filter(Boolean))]) } : values
      return withUrl(castRepo.updateCastMember(id, patch)!)
    }),

  remove: publicProcedure.input(z.number()).mutation(({ input: id }) => removeCharacter(id)),

  removeAll: publicProcedure.input(z.string()).mutation(({ input: seriesSlug }) => removeAllCharacters(seriesSlug)),

  // --- registry repair (main/features/cast/castMaintenance.ts) --------------

  /** Descriptor entries that would be purged. Read-only — nothing is deleted. */
  descriptorCandidates: publicProcedure.input(z.string()).query(({ input }) => purgeDescriptorMembers(input, true)),

  purgeDescriptors: publicProcedure
    .input(z.object({ seriesSlug: z.string(), confirm: z.literal(true) }))
    .mutation(({ input }) => purgeDescriptorMembers(input.seriesSlug)),

  /** Folds `loserId` into `winnerId`, keeping the loser's name as an alias. */
  merge: publicProcedure
    .input(z.object({ seriesSlug: z.string(), winnerId: z.number(), loserId: z.number() }))
    .mutation(({ input }) => mergeCastMembers(input.seriesSlug, input.winnerId, input.loserId)),
})
