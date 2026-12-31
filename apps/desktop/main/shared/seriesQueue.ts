/**
 * Serializes the stages that read what an earlier chapter wrote.
 *
 * Chapters are started independently (one `startChapterRun` per chapter), so by
 * default chapter 27's narration runs while chapter 26's is still going.
 * `narration` cannot survive that: it builds its prompt from story memory as of
 * its chapter (the earlier chapters' lines, summaries, threads and character
 * notes) and writes its own at the end. Chapter 27 narrating alongside 26 would
 * read memory without 26 in it and narrate as if 26 never happened.
 *
 * Group naming checks the registry for a name and then awaits (crops, embeds)
 * before inserting. Two chapters naming the same newcomer at once would both
 * miss the check and create two members; taking turns means the second sees
 * the first's name and tops that member up instead. It runs inside narration's
 * turn, so it gets that order from the same key.
 *
 * `castId`, `vision`, `tts`, `clean` and `video` only touch their own chapter's
 * rows, so they stay parallel — chapter 26 renders while 27 narrates, and 27's
 * vision starts without waiting for 26's narration. (castId's cast-gallery
 * read is best-effort: a face missed before an earlier chapter's group naming
 * enrolled that person stays a `#N` group, named from this chapter's prose.)
 *
 * FIFO per key, not "lowest chapter number first". Admitting strictly by number
 * would deadlock the moment a chapter is skipped or started out of order (28
 * waiting on a 27 nobody queued), and the queue order IS the order the user
 * pressed run in.
 *
 * Deliberately import-free so tools/checks/ can run it under plain node.
 */

/** Stages that must not overlap across chapters of the same series. */
export const CONTINUITY_STAGES = new Set(['narration'])

const chains = new Map<string, Promise<unknown>>()

/** True when something is already queued or running for this key. */
export function isQueueBusy(key: string): boolean {
  return chains.has(key)
}

/** Runs `task` after everything already queued under `key`. */
export function runInOrder<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve()
  // The chain must not break on a failed task, and must not hold its result.
  const next = prev.then(task, task)
  const tail = next.then(
    () => undefined,
    () => undefined,
  )
  chains.set(key, tail)
  // Last one out drops the key, so the map doesn't grow one entry per series forever.
  void tail.then(() => {
    if (chains.get(key) === tail) chains.delete(key)
  })
  return next
}
