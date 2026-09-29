---
name: add-pipeline-stage
description: Add a new pipeline stage or feature module to main/ — the feature-first folder, its tRPC router, its config, and (if it runs per chapter) its STAGE_ORDER entry. Use when adding a stage like vision/narration/tts/music, a new feature folder under main/features/, or a new tRPC sub-router.
---

> Paths below are relative to `apps/desktop/` (see the Monorepo section of AGENTS.md).

# Adding a pipeline stage / feature module

`main/` is feature-first. A feature owns **everything** for one stage: its prompts, its
byte-level helpers, its config, its tRPC router. Never split it across layer folders.

## Decide first: is it a stage, or just a feature?

- **A stage** runs per chapter inside `runChapterPipeline` and needs an entry in `STAGE_ORDER`.
- **A feature** is a domain the UI talks to (a library, an editor tool) and only needs a router.

`music` is the worked example of both: `features/music/` with its own router, and it was added
to `STAGE_ORDER` **after `tts`** because a music cue is placed in absolute chapter seconds,
which only exist once the panels have been voiced. Stage order is a data dependency, not taste.

## Steps

1. **Create `main/features/<name>/`.** One folder, everything in it. Typical shape, borrowed
   from `features/music/`:
   - `<name>.config.ts` — every tuning number in one reviewed file (like `PACING`, `MUSIC`).
     Numbers arrived at by looking/listening belong here, not scattered as literals.
   - pure modules (geometry, parsing, measurement) separated from the I/O ones — that split is
     what makes a `tools/checks/` script possible at all.
   - `prompts/` if it calls a model.
   - `router.ts` — or `routers/` when it has several (see `features/library/routers/`).

2. **Imports:** relative (`./config`) inside the feature, `~/` only when reaching outside it.
   A `~/` in the file is the visible signal that this file leaves its own feature.
   `features/*` may import `shared/*` and `core/*`; it must NOT import `pipeline/` except for
   the `StageRunContext` type, and should not import other features. Nothing in `shared/` or
   `core/` may import a feature — that one-way rule is what keeps the tree from re-collapsing.

3. **Wire the router:** add `<name>: <name>Router` to `appRouter` in `main/trpc/router.ts`.
   Every procedure gets a zod `.input(...)`. Types reach the renderer automatically.

4. **If it's a stage:** add the name to `STAGE_ORDER` in `main/pipeline/types.ts` (position =
   data dependency) and register a `StageHandler` in the `handlers` record in
   `main/pipeline/run.ts`. The handler takes `StageRunContext` and reports via `onProgress`.

5. **DB work:** new tables/columns go in `main/shared/db/schema.ts`, then `pnpm db:generate`.
   Never hand-edit `drizzle/`. Queries go in `shared/db/repository/`, never in the feature —
   a feature loading rows and joining them in JS is a query that hasn't been written yet.
   If you add a new asset FK, add it to **both** `repository/assetUsage.ts` and
   `sweepOrphanedAssets()`, or "unused" and "garbage" will disagree (`tools/checks/db.check.ts` pins this).

6. **Leave a check behind.** Any non-trivial pure logic gets one `tools/checks/<name>.check.ts` —
   see the `add-check-script` skill for the constraints.

7. `pnpm typecheck` (a project hook runs this for you on edits under `main/`), then `pnpm check`.

## Don't

- Don't put it in `shared/` until **three** features need it. Two sharing a helper is not yet
  an abstraction; a premature `shared/` is how the old layer-first tree grew.
- Don't ask "what kind of code is this?" — ask "which feature owns this?"
- Don't add a `resolve.alias` for `~/` in `nextron.config.js`; tsconfig `paths` is the one source.
