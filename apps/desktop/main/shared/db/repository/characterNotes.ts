import { and, eq, inArray, lt, notInArray, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { chapters, characterNotes, panelFaces, panels, type CharacterNote } from '../schema'

/**
 * Who each cast member is to the story, as of a chapter (schema `character_notes`, plan 31). Written by the
 * narration stage's end-of-chapter memory call; read onto the narrator's character cards.
 */

/** Each member's note as of chapter N: their latest row from a chapter before N. Members with none are absent. */
export function notesAsOf(memberIds: number[], chapterNumber: number, skipChapters: number[] = []): Map<number, CharacterNote> {
  if (memberIds.length === 0) return new Map()
  const rows = getDb()
    .select()
    .from(characterNotes)
    .where(
      and(
        inArray(characterNotes.castMemberId, memberIds),
        lt(characterNotes.chapterNumber, chapterNumber),
        skipChapters.length ? notInArray(characterNotes.chapterNumber, skipChapters) : undefined,
      ),
    )
    .orderBy(characterNotes.chapterNumber, characterNotes.id)
    .all()
  // Ascending, so the last write per member wins.
  return new Map(rows.map((r) => [r.castMemberId, r]))
}

/** The member's note as of `chapterNumber`, replacing what an earlier run of the same chapter wrote. */
export function setNote(castMemberId: number, chapterNumber: number, note: string): void {
  getDb().transaction((tx) => {
    tx.delete(characterNotes)
      .where(and(eq(characterNotes.castMemberId, castMemberId), eq(characterNotes.chapterNumber, chapterNumber)))
      .run()
    tx.insert(characterNotes).values({ castMemberId, chapterNumber, note }).run()
  })
}

/** A merge keeps the loser's history under the winner. */
export function moveNotes(fromMemberId: number, toMemberId: number): void {
  getDb().update(characterNotes).set({ castMemberId: toMemberId }).where(eq(characterNotes.castMemberId, fromMemberId)).run()
}

/**
 * The last chapter before N in which each name was on a face (castId names faces by the member's name), keyed by
 * the lowercased name. A name never seen before N is absent.
 */
export function lastSeenBefore(seriesSlug: string, names: string[], chapterNumber: number): Map<string, number> {
  if (names.length === 0) return new Map()
  const name = sql<string>`lower(${panelFaces.name})`
  const rows = getDb()
    .select({ name, chapter: sql<number>`max(${chapters.chapterNumber})` })
    .from(panelFaces)
    .innerJoin(panels, eq(panels.id, panelFaces.panelId))
    .innerJoin(chapters, eq(chapters.id, panels.chapterId))
    .where(
      and(
        eq(chapters.seriesSlug, seriesSlug),
        lt(chapters.chapterNumber, chapterNumber),
        inArray(
          name,
          names.map((n) => n.toLowerCase()),
        ),
      ),
    )
    .groupBy(name)
    .all()
  return new Map(rows.map((r) => [r.name, r.chapter]))
}
