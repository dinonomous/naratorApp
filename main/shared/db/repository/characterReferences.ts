import { desc, eq } from 'drizzle-orm'
import { getDb } from '../index'
import { characterReferences, type CharacterReference, type NewCharacterReference } from '../schema'

export function insertCharacterReference(values: NewCharacterReference): CharacterReference {
  return getDb().insert(characterReferences).values(values).returning().get()
}

export function listReferencesByCharacter(characterId: number): CharacterReference[] {
  return getDb()
    .select()
    .from(characterReferences)
    .where(eq(characterReferences.characterId, characterId))
    .all()
}

/**
 * The vision stage inlines one reference image per character into the Gemini
 * prompt (mirroring `encode_character_face()` — see Phase 5). Today's data
 * only ever has one reference per character, so "most recent" is an
 * unambiguous choice; the schema supports more for later.
 */
export function getPrimaryReference(characterId: number): CharacterReference | undefined {
  return getDb()
    .select()
    .from(characterReferences)
    .where(eq(characterReferences.characterId, characterId))
    .orderBy(desc(characterReferences.id))
    .limit(1)
    .get()
}

/** Row delete only — delete each reference's `assetId` via storage first, this doesn't. */
export function deleteByCharacter(characterId: number): void {
  getDb().delete(characterReferences).where(eq(characterReferences.characterId, characterId)).run()
}
