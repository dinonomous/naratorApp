# 31 — Story memory that holds the whole story

**Planned 2026-11-06, cut down 2026-11-07 (over-engineering review), built 2026-11-07 (uncommitted).**

## What is wrong (dev DB copy, 2026-11-05)

1. **The long-term summary forgets the start.** `totalSummary` is rewritten whole on every fold, capped at "2-3
   sentences" (`prompts/compression.ts`). Mafia Nanny ch1–38 is three sentences about ch36–38. The premise in ch1's
   summary (her parents' death, Bremerton, why she took the job) is gone.
2. **One reset loses it for good.** Raising Villains has 50 chapter summaries and an empty `totalSummary` (cursor 0):
   `clearStoryState` (a chapter image replace) wiped it, and the fold only ever adds chapter N−3. Its next run would
   fold ch48 into nothing, and ch1–47 would never come back, although their summaries are in the DB.
3. **Threads never close.** Mafia Nanny carries 50 open threads, mostly moment-level ("What has Davina spotted
   outside the car?"). `resolveHook` closes one by substring match, which almost never hits. All 50 go into every
   narration batch and every tag call.
4. **Re-narrating an old chapter reads the future.** `story_state` is one series-wide blob: re-narrate ch10 and it
   gets the summary through ch38, threads from ch41, and ch41's last lines as its "previous chapter".
5. **A returning character comes back as a stranger.** Myaon (Raising Villains, cat tribe, Ancient Tracker Guild)
   flirts openly with Alan in ch35 after he freezes her; she returns in ch51, 16 chapters later, still after him,
   and the narration never connects the two. Her card is "Guild Leader of fourth of the five great guilds"; the
   total summary is empty (point 2); ch48–50 don't mention her. Seolrang's proposal running gag (ch30–43, back in
   ch51) fails the same way. (Ch35's own narration is also broken, 3 lines for 102 panels: a separate bug.)

## Design: memory as of chapter N, from per-chapter rows

Memory for chapter N is read only from rows of chapters before N. Nothing series-wide is mutated, so a reset loses
nothing, a re-narrated old chapter never sees later ones, and every row has a chapter to tag it with.

| Prompt section | Source | Size |
|---|---|---|
| Story so far | one `line` per chapter before the last 3, tagged `[chX]` by the code | ~30 tokens a chapter |
| Previous chapter summaries | the full `story` summary of the last 3 chapters (`narrationMemoryTierChapters`) | as today |
| Open story threads | the `threads` list stored on the latest chapter before N | at most 8 |
| Known characters (cards) | each member's note as of N, plus "last seen chX" after a 5+ chapter gap | two sentences a member |

~1.7k tokens of lines at 59 chapters, ~3k at 100. `ponytail:` past ~150 chapters, fold the oldest lines into
blocks; not before a series needs it.

## Stage 1 — one structured call per chapter (`finalizeChapter`)

Today's plain "Summarize this manga chapter in 3-5 sentences" becomes one structured call on the `general` slot
(same count as today), given the rendered narration, the threads open when the chapter started, and the notes of
the cast members whose faces are in the chapter. It returns:

- `summary`: a story-bible entry, not a recap: names kept, what changed, cause and effect, no drama.
- `line`: the chapter in one sentence.
- `threads`: the updated open-thread list (keep / close / add), at most 8, story-level questions only.
- `characterNotes`: an updated note for each member whose standing changed, else nothing.

Stored without a migration for the first three: `chapter_summaries` already keeps one latest row per (chapter,
type), so `line` and `threads` are two more types. Notes go to the one new table (stage 2). "Where the last chapter
left off" reads chapter N−1's latest narration rows instead of `recentChunks`. `[ch…]` tags are stripped from
narration output so none is ever voiced.

## Stage 2 — character notes on the cards

- Table `character_notes`: cast member (FK, cascade), chapter number, note. A row is written only for a chapter in
  which the note changed; the note as of N is the latest row before N. Re-narrating an old chapter rewrites its own
  row and leaves later ones alone.
- `formatCharacterCards` (already filtered to the faces castId found in the batch) adds the note, and "last seen
  chX" when the member's last appearance is 5+ chapters back.
- One prompt rule: a returning character gets one clause of re-introduction; a running bit in their note is called
  back and escalated, never repeated word for word.
- Merging two members moves the notes; deleting one deletes them (FK).

## Stage 3 — retire the blob

- `story_state` is dropped with `totalSummary`, `openHooks`, `recentChunks`, `foldedThroughChapter`, the fold, the
  compression prompt, `addOpenHook`/`resolveHook`, and the `clearStoryState` calls on a chapter image replace and a
  re-chunk (a replaced chapter's summaries go with it, and nothing else depended on them).
- The tag prompt reads threads as of N instead of `openHooks`.
- UI (`StoryMemoryCard`): the chapter lines, the current threads, and the character notes, each editable as a row.
- `series.story.*` and the MCP `get_series` / `edit_story_memory` tools follow the new shape.

## Backfill

Old chapters have a `story` summary but no `line`: the first sentence of the summary stands in, at no cost, until the
chapter is next narrated. The old 50 threads and the old `totalSummary` are dropped (derived, and mostly noise).
Character notes start empty and fill as chapters are narrated.

## Verify (paid, only with the user's go)

Re-narrate Raising Villains ch35 (its narration is broken anyway), then ch51, and compare against today's text. Pass =
Myaon's and Seolrang's returns are callbacks, and no `[ch…]` is voiced.

## Checks

- `tools/checks/storyMemory.check.ts`: the prompt's sections for any N (lines vs full summaries, the first-sentence
  fallback), and that nothing at or after chapter N is read; tag stripping.
- `tools/checks/db.check.ts`: notes as of N, last seen, merge moves notes.

## Not built (cut 2026-11-07)

Block/era tiers and `story_arcs` (one line per chapter keeps more per chapter until ~150 chapters), arc hashes and
"changed since your edit" badges, `edited` flags (rows are per chapter, never overwritten), vision dialogue as extra
input (it was designed around the ch35 bug), a one-off call to prune the old threads.
