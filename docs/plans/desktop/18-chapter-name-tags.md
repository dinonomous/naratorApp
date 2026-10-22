# 18. Name tags inside one chapter

> Written 2026-10-14 from the user's direction. Scope: ONE chapter. A tag never leaves the chapter it was
> written in; cross-chapter identity stays the cast registry's job, as today.

## Why

On a new series nobody is named when vision and narration run. Today vision invents a label ("the man with the
scar"), the narrator rewrites it, and castResolve names the face groups only AFTER narration, from that rewritten
prose — so the names help the next chapter and never this one. Fixing a name means re-running narration.

## What changes, step by step

| Step | Today | With tags |
|---|---|---|
| castId | groups unnamed faces | same. Each group gets a chapter-local label `#1`, `#2`… (order of group id) |
| vision | green tag on NAMED faces only | unnamed faces in an undecided group get their label drawn too (`#3`). Vision writes `#3: "line"` as the speaker |
| narrate | writes names or invents descriptors | writes `{#3\|the scarred man}` where a name would go (first mention), `{#3}` after. May create its own, `{n1\|the cloaked figure}`, for someone with no tag |
| tag (panel split) | splits prose by sentence ranges | same; the splitter never cuts inside `{…}` |
| save | `text` | `template` (with tags) + `text` (tags rendered) |
| castResolve | names groups from prose; result only for next chapter | decides EVERY tag: `name`, `ignore` (no name) or `ask` (2-4 candidate names). Names a group exactly as today (`nameGroup`) |
| render | — | `text` = template with each tag replaced: its name, else its description |
| run | continues to tts | **pauses after narration while a question is open** |
| answer | — | chapter page: one card per question: the candidates, "No name", a text field. Saving re-renders `text`, re-writes the chapter summary, marks tts + video to redo |

Who controls what:
- **castId** owns the face groups and so the `#N` labels.
- **vision** only copies a label it sees on a face.
- **narrator** only copies tags, or makes an `n` tag. It never writes a name inside braces.
- **resolver (model)** decides names; **the person** decides the ones the model asked about, or overrides any.
- **render** is pure code: template + decisions → text. Everything downstream (tts, video, subtitles, thumbnail,
  editor) reads `text` and never sees a brace.

## Rules

- Tag syntax: `{ID|description}` or `{ID}`. `ID` = `#<n>` (face group) or `n<n>` (narrator's own). The description
  of a tag is the first one written for it.
- An unresolved tag renders as its description, capitalised at the start of a sentence.
- Tags replace NAMES only. Pronouns stay pronouns (Hindi verbs and English pronouns need gender, which the narrator
  already takes from the art).
- A narrator tag (`n1`) that gets a name is NOT enrolled in the cast: it has no face. Chapter-scoped by design.
- A `#N` tag named by the model or a person is enrolled through `nameGroup`, so the next chapter's castId knows the
  face. That is the only way a tag's result leaves the chapter.
- A manual narration edit (`refreshPanelNarration`) clears that panel's template: the person's words win and a later
  re-render leaves them alone.

## Story memory and the summary

Everything that leaves the chapter is written from RENDERED text, after the resolver: the chapter summary,
`recentChunks`, `openHooks`. So the narration stage stops writing story memory itself; `finalizeNarrationMemory` runs
after castResolve in `pipeline/run.ts`.

It runs even when the run pauses for questions, so the next chapter (which can start as soon as this chapter's
narration stage ends) is never left without this chapter's summary. Answering re-writes this chapter's summary
(latest row wins). `recentChunks`/`openHooks` keep the description: they only seed the NEXT chapter's first batch
and are not worth a rewrite.

## Data

- `narration_results.template` — text with tags; null = no tags or a hand edit (text is final).
- `chapter_tags` — one row per tag per chapter: `tag`, `description`, `face_group_id` (plain integer, not an FK:
  castId replaces undecided groups), `status` (`open | named | nameless | question`), `name`, `candidates` (JSON),
  `evidence`, `resolved_by`. Rewritten by every narration run; deleted with the chapter's narration.

## Order of work

1. Schema + migration, repository, pure `tags.ts` (parse, render, segment-safe split) + check.
2. vision: labels drawn on undecided faces; prompt step 1 learns `#N`.
3. narrator prompt + stage: templates, tag rows, memory moved to `finalizeNarrationMemory`.
4. resolver: tags in its state, `ask` with candidates; apply + render; pause hook in `runStages`.
5. `chapterTags.list` / `chapterTags.answer` (pipeline router) + the questions card in the narration view.

## Not in scope

- Tags across chapters, and merging two tags that turn out to be one person (pick the same name for both instead).
- Rewriting `recentChunks` / `openHooks` / `totalSummary` after an answer.
