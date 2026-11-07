# 28 — Live updates: the window follows what an agent changes

Follows 23 — agent harness over MCP (built; the plan is in git history, the system is documented in docs/desktop).

## How the renderer and main talk today

One channel, and it already works in both directions:

```
renderer  getTrpc() ── ipcLink ──► preload (window.electronTRPC) ──► ipcRenderer ═══╗
                                                                                    ║  Electron IPC
main      createIPCHandler({ router: appRouter, windows: [mainWindow] }) ◄══════════╝
             query / mutation  = request → response
             subscription      = main → renderer push (electron-trpc uses webContents.send underneath)

MCP harness ── HTTP :port ──► main/mcp/server.ts ──► appRouter.createCaller({})   (same procedures, no IPC)
```

Push isn't missing. There are already five subscriptions on it: `pipeline.events`, `thumbnail.events`,
`account.events`, `models.events` and `updates.events`. Webhooks, polling, a second `ipcMain`/`webContents.send` channel,
or `MessagePort` would add nothing a tRPC subscription doesn't already do with types.

**The gap is in what gets announced.** When the window makes an edit, it refetches its own data after the
`mutate()` resolves. An MCP tool goes through `createCaller` and makes the same edit, but nothing tells the window.
The only rows the window refetches by itself are the ones a pipeline run writes (`useRunRefresh` keyed on
`pipeline.events`).

## Routes that need main → renderer push

Each MCP action was checked against the mutation it calls and the renderer read that goes stale.

| MCP tool | Mutation it calls | Stale renderer read (where) | Today |
|---|---|---|---|
| `start_chapter_run` | `pipeline.run` | `usePipelineRun` (chapter page) attaches only **on mount** or when **it** starts a run | **Bug:** an open chapter page never shows the agent's run. The sidebar and activity page do show it (`useActiveRuns`) |
| `cancel_run`, `hold_run` | `pipeline.cancel`, agent queue | same | covered by `run-cancelled` once the page is attached |
| `answer_tags` | `chapterTags.answer` | `chapterTags.list` (NameQuestions, NarrationView) | stale until the run resumes and the stage ticks |
| `name_face_group`, `ignore_face_group`, `reopen_face_group` | `characters.groups.*` | `characters.list`, face groups (cast page, Cast ID view) | stale |
| `update_cast_member`, `merge_cast_members` | `characters.update`, `characters.merge` | `characters.list`, `characters.listReferences` | stale |
| `update_series` | `series.update` (+ a direct `seriesRepo.updateSeries` for `thumbnailPrompt`) | `series.get`, `series.list` | stale; the direct repo write skips any middleware |
| `edit_story_memory` | `series.story.put` | `series.story.get` (StoryMemoryCard) | stale |
| `set_voice_profile` | `tts.setSeriesProfile` | `tts.profile` (VoiceCard, VoiceProfileEditor) | stale |
| `edit_panel_narration` | `narration.refreshPanel` | `panels.listForChapter`, `tts.chapterLines` (NarrationView, TtsView, editor) | stale |
| `create_range`, `update_range`, `render_range` | `chapterRanges.*` | `chapterRanges.list` (videos page) | stale (`render_range` isn't a `pipeline.events` run) |
| `generate_intro` / `_outro` / `_thumbnail` | `chapterRanges.generate*`, `thumbnail.generate` | `chapterRanges.list`, series cover; `useThumbnailProgress` | progress streams already; the result row stays stale |
| any agent request queued, taken or answered | `agentQueue` (not a procedure) | `mcp.status` (AgentsCard: lastSeen, pending) | read once on mount |

The read-only tools (`get_*`, `list_*`) need nothing.

## Design: one "changed" stream, invalidated by topic

### Main

1. **`main/shared/changes.ts`** (new, import-free): a tiny bus.
   `emitChange({ topic, seriesSlug?, chapterId?, origin })` / `onChange(fn) → unsubscribe`, built on `EventEmitter`
   the way `onPipelineEvent` is. `topic` is the router namespace (`series`, `characters`, `chapterTags`,
   `chapterRanges`, `narration`, `tts`, `panels`, `mcp`).
2. **`main/trpc/trpc.ts`**: put a second middleware next to `logCalls`. After a mutation succeeds,
   `emitChange({ topic: path.split('.')[0], ...scopeFrom(rawInput) })`. `scopeFrom` picks up `slug`/`seriesSlug`/`chapterId`
   if the input has them. `createCaller` runs middleware too, so **every MCP action and every window edit is covered
   by this one line**, and there's no per-route bookkeeping. Skip `system.log`.
3. **`origin`**: create the MCP caller with a context, `appRouter.createCaller({ origin: 'agent' })` (`main.ts:124`),
   and give the IPC handler `createContext: () => ({ origin: 'window' })`. That needs `initTRPC.context<{ origin }>()`.
   With it the window can say "Claude renamed Alan" instead of reloading silently.
4. **`system.changes`** subscription in `main/trpc/system.ts`: `observable((emit) => onChange(emit.next))`.
5. **Writes outside a procedure** call `emitChange` themselves: `seriesRepo.updateSeries` in `mcp/tools/actions.ts`
   (or route it through `series.update`, which is simpler), and `agentQueue` on enqueue/take/answer
   (topic `mcp`).

### Renderer

6. **`renderer/lib/changes.ts`** (new): one app-wide `getTrpc().system.changes.subscribe` opened lazily on first
   listener, and `subscribeChanges(match, fn)`. One IPC subscription in total, not one per hook.
7. **`hooks/useQuery.ts`**: add an optional `topics` argument (`{ topic, seriesSlug?, chapterId? }[]`). When a
   matching change arrives, call `refetch()`. That's the existing no-skeleton refetch, so lists keep their scroll.
   Debounce at about 150 ms so a burst (merge = several writes) costs one read.
8. **Resource hooks** pass their topic: `useSeries` → `series`, `useCharacters` → `characters`,
   `useChapterRanges` → `chapterRanges`, `usePanels`/`useChapter` → `panels`+`narration`, `useSeriesStages` → none
   (runs already cover it). The components that read without `useQuery` (StoryMemoryCard, NameQuestions,
   VoiceCard, NarrationView, TtsView, AgentsCard) either move onto `useQuery` or call `subscribeChanges` directly.
9. **`usePipelineRun`**: also listen to the unfiltered `pipeline.events` (or `useActiveRuns`) for a `run-started` on
   *this* chapter and `attach(runId)`. This fixes the first row of the table on its own and doesn't need the bus.
10. **Optional toast**: when `origin === 'agent'`, show a quiet toast ("Agent updated the cast"), with one id per topic
    so a burst shows once.

### What this replaces

`useRunRefresh` stays: runs write rows without going through a mutation. The bus only covers edits.

## Stages

| # | What | Size |
|---|---|---|
| 1 | `usePipelineRun` attaches to a run started elsewhere (item 9). This fixes the most visible symptom | XS |
| 2 | Main: `changes.ts`, mutation middleware, `system.changes`, typed `origin` context (items 1–5) | S |
| 3 | Renderer: `lib/changes.ts`, `useQuery` topics, resource hooks + the six direct readers (items 6–8) | S–M |
| 4 | Agent-origin toasts (item 10) | XS |

**Checks.** `tools/checks/changes.check.ts` checks `scopeFrom` and topic matching, both pure. Live: with the app
open on the cast page, run `name_face_group` from a harness and see the name change without navigating. Do the same
for a chapter page during `start_chapter_run`.

**Not doing:** fine-grained row patches over the stream (send ids, let the page refetch); per-procedure invalidation
maps (the router namespace is enough); multi-window (there is one window, and `createIPCHandler` already takes a list).
