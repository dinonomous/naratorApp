import { TRPCError } from '@trpc/server'
import * as castRepo from '~/shared/db/repository/castMembers'
import { mediaUrlOrNull } from '~/shared/storage/server'
import type { CastMember } from '~/shared/db/schema'
import { isDescriptor } from './prompts'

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
export function toView(c: CastMember) {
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

export const withUrl = (c: CastMember) => toView(c)

export function requireCharacter(id: number) {
  const character = castRepo.getCastMember(id)
  if (!character) throw new TRPCError({ code: 'NOT_FOUND', message: `No such character: ${id}` })
  return character
}
