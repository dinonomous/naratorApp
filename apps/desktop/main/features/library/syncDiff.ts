/**
 * Which source chapters are new to the library — pure and import-free so
 * tools/checks/syncDiff.check.ts runs under plain node. A chapter is new if
 * its number is not in the library yet; a source may list a number twice, so
 * duplicates inside one response only register once.
 */
export function newSourceChapters<T extends { number: number }>(sourceChapters: readonly T[], existingNumbers: Iterable<number>): T[] {
  const seen = new Set(existingNumbers)
  const fresh: T[] = []
  for (const chapter of sourceChapters) {
    if (seen.has(chapter.number)) continue
    seen.add(chapter.number)
    fresh.push(chapter)
  }
  return fresh
}
