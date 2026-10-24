# 24 — Main process + database audit (2026-10-24)

Scope: `apps/desktop/main/` (34k lines, 257 files) and the SQLite schema, measured against the
Electron/IPC/DB guidance the user pasted. Run **after** the renderer cleanup session lands: these
edits touch `package.json`, `schema.ts` and a migration, and saving them restarts `pnpm dev`.

How it was measured:

- Knip 5, run via `dlx` with an out-of-tree config. Entries: `main.ts`, `preload.ts`, the 5 worker entries
  from `nextron.config.js`, `tools/checks`, `tools/evals` and the renderer pages.
- A `.backup()` copy of the dev `app.db` (30 MB) for row counts, `foreign_key_check`, `integrity_check` and
  orphan queries.
- An extracted `dist/linux-unpacked/resources/app.asar` (169 MB) for what actually ships.

## Already at the bar (no change)

| Guidance | State here |
|---|---|
| contextIsolation / nodeIntegration off / sandbox | All three in `core/window.ts`; preload requires only `electron` |
| Typed IPC, no raw channels | One tRPC router; preload exposes `electronTRPC` + `getPathForFile` only |
| zod on every boundary | Every procedure that takes input has `.input(z…)`; the ~30 without are parameterless |
| Handlers stay thin | True for most routers. Exceptions are F-4 and F-5 |
| Offload heavy work | ONNX in piscina workers, ffmpeg in child processes; main-thread sync fs is `existsSync` stats only |
| Navigation / popups | `setWindowOpenHandler` deny + `will-navigate` origin guard |
| Fuses | runAsNode, NODE_OPTIONS, inspect off; asar integrity on |
| Local servers | Media server: 127.0.0.1 + per-launch token. MCP: Host + Origin guards + constant-time bearer |
| Error hygiene | 0 empty catches, 0 ts-ignore, 0 TODOs; every `.catch(() => {})` is temp-file `rm` |
| DB integrity | 0 FK violations, `integrity_check` ok, no dangling range members |
| Performance | Largest table 6.4k rows. Nothing is slow, so **no denormalization** ("profile first") |

## Suggestions from the pasted guidance that are rejected

- **electron-vite.** Nextron is wired into the build, the worker entries and the CLAUDE.md gotchas. Switching would
  be a multi-day migration that only buys dev-loop speed. Revisit only if nextron stops being maintained.
- **`{ success, data, error }` results.** tRPC already sends typed errors with codes (`TRPCError`), and it sends stacks
  only when `NODE_ENV !== 'production'`. Wrapping every result would throw away the typed error path the renderer's
  `reportError` uses.
- **Command classes + Vitest.** Features are functions with injected deps, and `tools/checks` already runs them
  without Electron. The desktop has no test framework on purpose. The test overhaul is a separate, deferred plan.
- **Window pooling / BrowserView.** There is one window.

## Findings, in the order to fix them

| Id | Sev | Finding | Fix |
|---|---|---|---|
| F-1 | **High (bug)** | `chapter_ranges.status='rendering'` is never reclaimed. Quit or crash mid-render and the range stays "rendering" forever, and `replaceChapterImages` (`repository/chapterImages.ts:157`) then refuses every member chapter's re-import | Reclaim it at startup next to `reclaimOrphanedRunningJobs` (`'rendering'` → `'failed'`) + a db.check assert |
| F-2 | **High (size)** | Renderer-only packages sit in `dependencies`, so electron-builder ships them in the asar a second time. Next has already bundled them. About 40 MB: lucide-react 29, @radix-ui + radix-ui 6, fonts 2, sonner, cva, cn | Move them to `devDependencies`. Main imports none of them (checked). Then `pnpm -C apps/desktop smoke` (CLAUDE.md: boot the packaged app after any dep change) |
| F-3 | Med (security) | No Content-Security-Policy and no permission handler. The renderer needs no permissions (no clipboard, notifications or media APIs) | `session.setPermissionRequestHandler(→ false)` + `setPermissionCheckHandler(→ false)`. A CSP header on `app://` responses in `core/serve.ts`, packaged only (dev needs Next's eval): `default-src 'self'`, `script-src 'self'` + the theme-boot script's sha256, `img/media/connect` adding `http://127.0.0.1:*`, `img-src` adding `https:` for covers. Verify with `smoke` |
| F-4 | Med (design) | `chapterRanges.render` runs about 60 lines of orchestration (intro, outro TTS, end credits, concat, asset swap) inside the tRPC handler | Move it to `pipeline/rangeRender.ts`; the handler becomes validate → call → `withUrl` |
| F-5 | Med (dup) | "write bytes to tmp → `replaceAsset` → rm tmp" is hand-rolled 4× (`thumbnail/router.ts` ×2, `chapterRanges.ts` ×2) | `replaceAssetWithBytes(oldId, bytes, ext, onNew)` in `shared/storage/lifecycle.ts`, beside `replaceAsset` |
| F-6 | **Done** (option b: no hand-written SQL). Migration 0001 drops `artifacts` and adds `series.full_recap_asset_id`; `carryFullRecaps` (shared/db/baseline.ts) moves the 4 dev-DB recaps across before the sweep. Proven on a copy of the dev DB. It also showed one superseded July cover of `the-mafia-nanny-legacy` that only a stale `artifacts` row held; the first boot's sweep reclaims it |
| F-7 | Low (1NF) | Range membership is `chapter_ranges.chapter_ids_json`. Correct today because `removeChapterFromRanges` scrubs it, but nothing in the DB enforces it, and the lock check loads and JSON-parses every range in the series | `chapter_range_members(range_id, chapter_id, position)` with FKs + cascade. **Ask the user first**: 3 readers, a migration, and no failure today |
| F-8 | Low (dead) | Dead code (declared, never used): `listArtifacts`, `listChapterImageStripsByChapterIds`, `updatePanelVideoEffect`, `listScenesByChapter`, `encodeCharacterFaceAsset`, `DEFAULT_GAIN`. `musicStage` stays: disabled on purpose | Delete |
| F-9 | Low (surface) | About 33 exports used only inside their own file (Knip "unused exports" with in-file uses). Constants kept exported for evals were already counted as used | Drop the `export` keyword. Leave exported **types** alone (they document signatures) |
| F-10 | Low (deps) | `axios` (4 files, sources/) where Node's `fetch` is already used everywhere else; `dotenv` loads `userData/.env` in packaged builds too | Port `sources/*` to `fetch` (`arraybuffer` → `res.arrayBuffer()`, timeout → `AbortSignal.timeout`). Keep dotenv (it's the dev knob loader); confirm with the user whether a packaged `.env` override is wanted |
| F-11 | Low (trust) | Scraper parsers take vendor JSON as `any` (`sources/mangadex/api.ts` ×8, `webtoons/api.ts`) | A small zod schema per vendor response; a site change then fails with a named error instead of `undefined` deep in a chapter |
| F-12 | Low (index) | Redundant: `chapters_series_slug_idx`, `panels_chapter_id_idx` and `cast_members_series_slug_idx` are leftmost prefixes of unique indexes. Missing on queried FKs: `panel_faces.group_id`, `face_groups.cast_member_id` | Drop the 3, add the 2, in one migration (with F-6) |
| F-13 | Low (db) | Migrations run with FKs off, and nothing checks for orphans afterwards | After `migrate()`, run `PRAGMA foreign_key_check`; log a warning naming the count per table |
| F-14 | Low | `audioLayers.ts:32` counts with `.all().length`; the media server compares its token with `!==` and sends `ACAO: *` | `count()`; ACAO set to the renderer origin |

## Status (2026-10-24, end of session)

| Id | State |
|---|---|
| F-1 | **Done.** `reclaimInterruptedRenders()` at startup + db.check assert |
| F-2 | **Done.** 8 packages moved; asar 169 → 139 MB; smoke passes |
| F-3 | **Done.** Permissions denied except `fullscreen` (`<video controls>`); CSP on every served HTML, inline scripts hashed per response; smoke `consoleErrors: ok` |
| F-4 / F-5 | **Done.** `pipeline/rangeRender.ts`; `replaceAssetWithBytes` in lifecycle.ts replaces the 4 copies |
| F-6 | **Done** (option b: no hand-written SQL). Migration 0001 drops `artifacts` and adds `series.full_recap_asset_id`; `carryFullRecaps` (shared/db/baseline.ts) moves the 4 dev-DB recaps across before the sweep. Proven on a copy of the dev DB. It also showed one superseded July cover of `the-mafia-nanny-legacy` that only a stale `artifacts` row held; the first boot's sweep reclaims it |
| F-7, F-11 | Skipped by the user's call |
| F-8 / F-9 | **Done.** 6 dead declarations deleted, 32 exports made file-local. Kept on purpose: `musicStage`, `SettingsError`, `AgentQueueError`. `listArtifacts` goes with F-6 |
| F-10 | **Done** for axios: `sources/shared/http.ts` (fetch); its query format was proven identical to axios's on all 3 MangaDex param shapes; live GETs to MangaDex, Webtoons and Asura ok; `sourcesHttp.check.ts`. userData/.env is now read only by test-channel builds (CI stamps `releaseChannel: test`); stable ignores it. The test-channel package was NOT built locally (blocked); first verified by the next test-channel CI run |
| F-12 | **Done.** Migration 0046: 3 redundant indexes dropped, 2 FK indexes added; query plans checked on a DB copy. Dev DB snapshot: `app.db.before-plan24` |
| F-13 | **Done.** `foreign_key_check` after `migrate()`, warns with counts per table |
| F-14 | `count()` done. CORS `*` left as is: the per-launch token gates every request, and narrowing the origin risks the editor's canvas reads (app:// vs localhost) |
| Extra | `ttsPunct.check.mjs` moved from `main/ml/` to `tools/checks/` and now runs in `pnpm check`. `scenes` is a one-row-per-chapter placeholder table (no segmentation exists): drop it with the squash |

**Migration squash: done (2026-10-24).** Prod D1 showed 2 devices, both the developer's (admin): Linux, 249
starts, and Windows, 1 start on 1.0.0. The second account has no device. The 47 migrations are now
`drizzle/0000_baseline.sql`; the old chain and the baseline build identical schemas (all 28 tables compared).
`shared/db/baseline.ts` adopts a DB at the old head (checked on a copy of the dev DB: rows unchanged, 0 FK
violations) and refuses older ones; covered by db.check. The old files are in git history.
Found while comparing: the dev DB has 2 columns no migration ever created, `panel_faces.pinned` (all 0) and
`cast_member_refs.panel_face_id` (1 row set). They're inert (Drizzle names its columns) and left in place.

## Order of work

1. Wait for the renderer session (`Renderer cleanup and code quality audit`) to finish; check `git status`.
2. F-1, F-8, F-9, F-13, F-14 (no schema or deps changes) → `pnpm typecheck && pnpm check && pnpm lint`.
3. F-4, F-5 (refactor, same behaviour) → same checks.
4. F-6 + F-12 (`pnpm db:generate`, one migration; snapshot `app.db` first) → `db.check`.
5. F-2, F-3, F-10 (deps + packaged-only CSP) → `pnpm -C apps/desktop smoke`.
6. `pnpm format`, a final Knip run, and an update to CLAUDE.md for anything that moved.

F-7 and F-11 need the user's go.
