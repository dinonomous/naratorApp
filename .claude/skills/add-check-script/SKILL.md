---
name: add-check-script
description: Write an apps/desktop tools/checks/*.check.ts assert script — the desktop's test convention. Use when adding or fixing a desktop test, when logic needs pinning, or when about to reach for Jest/Vitest in apps/desktop (it has none; apps/api uses vitest and apps/web uses Playwright).
---

> Paths below are relative to `apps/desktop/` (see the Monorepo section of CLAUDE.md).

# Writing a `tools/checks/*.check.ts`

This repo has **no test framework**. Tests are standalone assert scripts in `tools/checks/` at the
repo root, compiled by plain `tsc` and run under plain `node` via `pnpm check`. Do not add
Jest, Vitest, or any runner — the constraint is the point.

## Hard constraints (all enforced by `pnpm check` failing)

- **Lives in `tools/checks/`**, not beside the code it tests.
- **Imports by relative path**: `import { planMusic } from '../main/features/music/musicPlan'`.
  **Never `~/`** — there is no bundler here to resolve the alias.
- **Everything it transitively reaches must resolve without a bundler**, and must not touch
  Electron, the live DB, or a real model. This is why repositories import `getDb` from
  `./connection` (types only) and never from `./index` (which calls `app.getPath()` at module load).
  If your import chain drags in `electron`, the fix is usually upstream: split the pure part out.
- **`import assert from 'node:assert/strict'`** — that's the whole framework.
- The DB exception: `tools/checks/db.check.ts` points the **real** repositories at an in-memory
  better-sqlite3 and tests the actual SQL. Follow that file if you need DB coverage.

## Shape

Open with a comment saying **what failure this pins that a typecheck cannot see**. That is the
entire justification for the file existing, and every check here has one. From `musicPlan.check.ts`:
the failure modes are musical, not type-level — a bed restarting every eight seconds, a loud
master pinning the narration. None of that shows up in a typecheck.

Then: small builder helpers for fixtures, then flat `assert.equal` / `assert.deepEqual` calls.
No describe/it, no fixtures directory, no mocking library.

## What deserves a check

Pure logic with a real failure mode: geometry, parsing, planning, scoring, a money/security path,
a state machine. `scene.check.ts` is the strongest pattern in the repo — it proves the ffmpeg
backend and the renderer's canvas backend agree frame for frame, which nothing else could.

Trivial one-liners need no check. One runnable check per piece of non-trivial logic, not a suite.

## Run it

```bash
pnpm check
```

Compiles `tools/checks/tsconfig.json` to `node_modules/.cache/checks/` and runs every `*.check.js`,
stopping at the first failure.
