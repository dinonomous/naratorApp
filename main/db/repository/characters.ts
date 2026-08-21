import { and, eq } from 'drizzle-orm'
import { getDb } from '../index'
import { characters, type CharacterRow, type NewCharacterRow } from '../schema'

export function insertCharacter(values: NewCharacterRow): CharacterRow {
  return getDb().insert(characters).values(values).returning().get()
}

export function getCharacter(id: number): CharacterRow | undefined {
  return getDb().select().from(characters).where(eq(characters.id, id)).get()
}

export function getCharacterByName(
  seriesSlug: string,
  name: string,
): CharacterRow | undefined {
  return getDb()
    .select()
    .from(characters)
    .where(and(eq(characters.seriesSlug, seriesSlug), eq(characters.name, name)))
    .get()
}

export function listCharactersBySeries(seriesSlug: string): CharacterRow[] {
  return getDb().select().from(characters).where(eq(characters.seriesSlug, seriesSlug)).all()
}

export function updateCharacter(
  id: number,
  values: Partial<Omit<NewCharacterRow, 'id' | 'seriesSlug'>>,
): CharacterRow | undefined {
  return getDb().update(characters).set(values).where(eq(characters.id, id)).returning().get()
}

/** Deletes only the character row — caller cleans up its references/assets. */
export function deleteCharacter(id: number): void {
  getDb().delete(characters).where(eq(characters.id, id)).run()
}
