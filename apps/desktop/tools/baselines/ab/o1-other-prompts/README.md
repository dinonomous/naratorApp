# Plan 33 O1: the other prompts, audited 2026-11-14

Sonnet (the `narrator-writer` agent) answered each prompt as the app builds it; nothing here is a paid call.

## Thumbnail hook pick: baseline only, prompt NOT changed

`thumbnail-hook-rv55-60-run1.json` / `run2.json`: the current prompt on Raising Villains ch55-60 (598 panels, a 36 KB
digest, the same shape as the documented "Chapters 13-18" failure). Both runs filled all six `chapterPeaks` and picked
the range's biggest moment, Alan destroying the artificial god in ch55: the FIRST chapter, so no recency bias. At the
ceiling there is nothing for an end-of-prompt reminder to improve, so none was added. Revisit only if a wrong pick shows
up on the production model. Rebuild the prompt with `tools/evals/thumbnail-hook-ab.ts`.

## castResolve: structure fixed, decisions unchanged

`castresolve-rv61-*.json`: all 20 face groups of RV ch61 (`tools/evals/cast-resolve-prompt.ts --undecided <all ids>`),
old prompt (one user message) vs new (rules as `system`, the chapter in `<chapter>`, a one-line tail last).

| runs compared | identical decisions of 20 |
|---|---|
| old vs old | 16 |
| new vs new | 18 |
| old vs new (four pairs) | 16-17 |

Every run answered all 20 tags. The tags that differ (#4, #6, #16, #20) differ between two runs of the SAME prompt as
well, so the change is neutral on quality and the gain is structure only.
