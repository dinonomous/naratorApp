# Plan 07: Known bugs and maintainability

Two parts:

- **B1, known bugs.** These were found by the docs pass, confirmed in the code and listed in the audit's
  "Known, confirmed". They are small user-visible or money-visible bugs, and **B1 goes before the first
  release.**
- **M1-M5, the maintainability findings** (D-7, D-8, D-9, D-10, D-12, D-13). No ship risk. Do them after plans
  05 and 06, or whenever a stage is already in the file.

## Key files

| Path | Finding |
|---|---|
| `apps/desktop/main/core/config.ts` (`narrationWordsPerPanel`), `main/features/narration/narration.ts` (the `buildNarrationPrompt` call), `main/features/narration/prompts/narration.ts` (`wordsPerPanel = 13` default) | `NARRATION_WORDS_PER_PANEL` has no effect |
| `apps/desktop/main/features/tts/sarvamTts.ts`, `main/shared/llm/usageTracker.ts` (`recordUsage`) | Sarvam TTS spend never reaches `llm_calls` |
| `apps/desktop/renderer/components/chapter/PipelineSidebar.tsx` (reset texts, ~lines 201 and 221) | The reset dialog says faces are kept |
| `apps/desktop/main/features/thumbnail/openrouterImage.ts` (the retry loop's final throw) | Throws the message "undefined" |
| `apps/desktop/renderer/components/chapter/RawImageBboxCanvas.tsx` (888 lines), `main/shared/llm/llmService.ts` (601), `renderer/components/chapter/FramingEditor.tsx` (505), `renderer/components/series/ChapterRangesSection.tsx` (493), `main/features/cast/router.ts` (483), `main/features/video/videoRender.ts` (466) | D-7 oversized files |
| The 9 `eslint-disable react-hooks/exhaustive-deps` sites listed in the audit | D-8 |
| `apps/desktop/main/features/sources/mangadex/api.ts`, `webtoons/api.ts` | D-10: `any` at the external-JSON boundary |
| `renderer/components/chapter/FaceTagMenu.tsx`, the icon-only `<button>`s outside `components/ui` | D-12 accessibility |
| `apps/desktop/main/features/settings/catalogParse.ts` | D-9: two `../../shared` relative imports where `~/` is the rule |

## Stages

| Stage | Scope | Done means |
|---|---|---|
| B1 | The four known bugs | each has a check or a stated manual verification; typecheck, check, lint green; no paid call |
| M1 | Split `llmService.ts`; thin `cast/router.ts` | no behaviour change: all checks green, plus plan 06 T5 if it exists; the router's procedures are one-liners into `castMaintenance.ts` |
| M2 | The 9 `exhaustive-deps` disables | each site is fixed or carries a one-line reason; a stale closure that was real is listed in the report |
| M3 | `RawImageBboxCanvas` geometry and drag hook; `FramingEditor`; `ChapterRangesSection` | a pure geometry module with a check; the editor behaves the same (CDP screenshots before and after) |
| M4 | MangaDex and webtoons zod schemas | `any` count in `sources/` goes to 0; a check parses a recorded payload |
| M5 | Accessibility, the D-9 imports, and D-13 console calls | icon-only buttons have `aria-label`; the tag menu closes on Escape; `catalogParse.ts` uses `~/`; console calls are scoped `log` |

### B1: known bugs

1. **`NARRATION_WORDS_PER_PANEL`:** pass `config.narrationWordsPerPanel` into the `buildNarrationPrompt` call in
   `narration.ts`.
   - The default is 13 on both sides, so default behaviour doesn't change, and no paid run is needed to verify.
   - The check asserts that the prompt builder's `wordBudget` follows the option. `narration.check.ts` may
     already reach the builder; extend it.
2. **Sarvam TTS spend:**
   - call `recordUsage()` from the Sarvam path, one row per request (or per chunked synth call, whichever
     `usageTracker`'s ledger expects), with the provider, model, character count and latency;
   - `cost` stays null. CLAUDE.md: "Cost is only what the provider bills back", and Sarvam returns no cost;
   - check whether `llm_calls` has a column for a non-token unit. If there is none, put the character count in
     `inputTokens` **only if** the Usage page labels it correctly; otherwise stop and report. A schema column is
     a user-visible ledger change;
   - the chapter attribution comes from `withUsageScope` automatically. Don't pass it at the call site;
   - **check telemetry:** `toLlmCallEvent` is the allowlist of what leaves the machine. A new row must still
     pass through it with counts only (`telemetry.check.ts`).
3. **Reset dialog text:**
   - read what the reset procedure actually deletes (`pipeline/routers/pipeline.ts` reset →
     `library/chapterMaintenance.ts`);
   - if faces are deleted, fix the two texts to say so;
   - **if the user intends faces to be kept, that is a behaviour change.** Ask the user; don't pick one.
4. **openrouterImage "undefined":**
   - find the path where the loop ends with `lastError` still unset (a retryable response that `continue`s
     without assigning it), and assign the real error there;
   - add a check through the extracted retry decision, or with an injected `fetch` that returns a retryable
     status 3 times. The thrown message must name the HTTP status.

### M1: `llmService.ts` and `cast/router.ts`

- Split `llmService.ts` along the lines the audit names: provider wiring (`providers.ts`), retry and cooldown
  (`retry.ts`), and structured output with the schema-in-prompt fallback (`structured.ts`).
  - `LLMService`'s public surface (`generate`, `generateParsed`, `generateWithContent`, the constructor
    options) stays identical. No caller changes.
  - Coordinate with plan 01 C3: if C3 hasn't landed, don't start M1. Both edit the same `invoke` sites.
- `cast/router.ts`: move the inline logic of each procedure into `castMaintenance.ts` (or the owning cast
  module), and keep the procedures as input schema plus one call.
- **Verify:**
  - `pnpm check` and typecheck are green;
  - diff the exported names of `llmService.ts` before and after (`grep "^export"`), and they must match;
  - in dev, one cast page loads and one cast mutation works over CDP. Use local-only procedures (rename or
    merge a group), no paid call.

### M2: `exhaustive-deps` disables

- The sites: `NarrationView.tsx`, `FramingEditor.tsx` ×2, `AccountCard.tsx`, `EffectsDialog.tsx`,
  `RawImageBboxCanvas.tsx` ×2, `hooks/useQuery.ts`, `useAccountStatus.ts` (which already has a reason).
- For each: decide whether the omitted dependency can go stale. Then do one of:
  - fix it (a ref for the latest callback, or a stable callback);
  - keep the disable with a one-line reason.
- **`useQuery.ts` first:** it is shared, so a stale closure there is a bug everywhere.
- The report lists each site and its verdict. A real stale-closure bug gets a sentence on what the user would
  have seen.

### M3: renderer component splits

- `RawImageBboxCanvas.tsx`: extract the canvas maths and hit-testing into a pure module
  (`renderer/lib/bboxGeometry.ts` or next to the component), with a check. Move the pointer state machine into
  a `useBboxDrag` hook. The component keeps the UI.
- `FramingEditor.tsx` and `ChapterRangesSection.tsx`: split only along existing seams (list, form, progress). No
  new abstraction with one caller.
- **Verify:** CDP screenshots of the chapter editor before and after at the same viewport, and a scripted
  drag of one bbox handle that moves the box the same amount. See the memory note on CDP.

### M4: scraper payload schemas

- zod schemas for the MangaDex responses the adapter reads, and for the one `any` in `webtoons/api.ts`. Parse at
  the boundary, and map a schema failure to a clear "MangaDex changed its API" error.
- The check parses a small recorded payload (committed under `tools/checks/fixtures/`, no network), plus one
  with a missing field.

### M5: small cleanups

- `aria-label` on icon-only buttons outside `components/ui`. Keep `title` as the tooltip.
- `FaceTagMenu.tsx`: close on Escape, and return focus to the trigger.
- `catalogParse.ts`: `~/` for the two cross-module imports.
- D-13: replace raw `console.*` in `main/` with `log.scope('<module>')` from `core/logger`. Do it file by file,
  only where the file is already being touched. It is low value on its own; skip it if the stage runs long.

## Docs to update

- `docs/desktop/llm-and-settings.md` after M1 (the file layout).
- `docs/desktop/stages/narration.md` and `docs/desktop/configuration.md`, which document `NARRATION_WORDS_PER_PANEL` (B1).
- `docs/desktop/account-and-telemetry.md` if B1 changes what a Sarvam row looks like in telemetry.
- `docs/audit/desktop-code-quality.md`: mark each id fixed, with the commit.
