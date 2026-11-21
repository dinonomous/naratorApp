# Renderer (Next.js UI)

The desktop UI in `apps/desktop/renderer/`: every page and route, the component groups, the typed tRPC usage pattern, the hooks, the "ink & paper" design language, shadcn usage and theme handling. IPC contracts are in [ipc](./ipc.md); the stages the UI drives are in [pipeline](./pipeline.md).

## Key files

| Path | Role |
|---|---|
| `apps/desktop/renderer/pages/` | Pages Router routes (see the route table). Static export (`output: 'export'`), so no server code. |
| `apps/desktop/renderer/pages/_app.tsx` | Fonts, `AccountGate` > `AppShell` > page, `ModelDownloadDialog`, `Toaster`, `globals.css`. |
| `apps/desktop/renderer/pages/_document.tsx` | Injects `THEME_BOOT_SCRIPT` in `<head>` before first paint. |
| `apps/desktop/renderer/lib/trpc.ts` | `getTrpc()`: lazy typed tRPC client over electron-trpc's `ipcLink`. |
| `apps/desktop/renderer/lib/trpcTypes.ts` | `RouterOutputs` (inferred output types for every procedure). |
| `apps/desktop/renderer/lib/stages.ts` | The stage table: labels, icons, review checkpoints, `stagesInPlay()`, `chapterState()`. |
| `apps/desktop/renderer/lib/emotions.ts` | `emotionLook`: the one colour and label per narration emotion (narration view, TTS view, voice editor). |
| `apps/desktop/renderer/lib/theme.ts` | Light / dark / system preference, boot script, `useTheme`. |
| `apps/desktop/renderer/lib/utils.ts` | `cn` (re-exported from the `cn` package), `formatBytes`, `parseSqliteTs`. |
| `apps/desktop/renderer/styles/globals.css` | Tailwind v4 tokens and the component classes: the whole design language. |
| `apps/desktop/renderer/next.config.js` | `output: 'export'`, `externalDir`, `distDir` by `NODE_ENV`, `trailingSlash`, unoptimized images. |
| `apps/desktop/renderer/tsconfig.json` | `@/*` -> renderer, `~/*` -> `../main/*` (type and pure-module imports only). |
| `apps/desktop/components.json` | shadcn config (new-york, lucide, neutral, `renderer/styles/globals.css`). |
| `apps/desktop/eslint.config.mjs` | Only the two react-hooks rules, on `renderer/**`. |
| `apps/desktop/main/preload.ts`, `renderer/preload.d.ts` | `window.electronTRPC` and `window.native.getPathForFile`. |

## How the renderer talks to main

```ts
import { getTrpc } from '@/lib/trpc'
const list = await getTrpc().series.list.query()
await getTrpc().pipeline.run.mutate({ seriesSlug, chapterNumber })
const sub = getTrpc().pipeline.events.subscribe({ runId }, { onData })
```

- **`getTrpc()` is lazy on purpose.** `ipcLink()` needs `window.electronTRPC` (from the preload), which does not exist during Next's SSR/static export; creating the client at module top level would crash the page. Call it inside effects and handlers. In dev it also sets `window.trpc` for console poking.
- Types flow from `main/trpc/router.ts` (`AppRouter`). `RouterOutputs['chapters']['list'][number]` is how components name a row type. Never hand-write DTOs.
- Bytes never cross IPC: media is loaded by URL from the localhost media server (`videoUrl`, `imageUrl`, `audioUrl`, `panelUrl(...)` fields on rows). The one exception is file paths: drops and pickers give a path (`window.native.getPathForFile(file)` or `files.pickPath`), and main imports it.
- The renderer may value-import **import-free** modules from main via `~/`: `pipeline/types`, `features/video/{clipPlan,scene,kenBurnsGeometry,effects,audioMix,watermark,introScript,intro.config}`, `features/thumbnail/steps`, `features/tts/{voiceProfile,engines/specs,engines/<id>/spec}`, `features/narration/{pacing.config,tags}`, `features/labelling/speakers`, `shared/settings/slots`. Anything touching sharp/electron/DB must not be reachable this way (`next.config.js` `experimental.externalDir`). `@/` is the renderer's own alias and `~/` is main's; they cannot share a prefix because the renderer type-imports `AppRouter` and both tables are live in one compile.
- Errors: catch and `toast.error(title, { description })` (sonner); no unhandled rejections.

## Routes

Static export with `trailingSlash`. Series and chapter pages read `?slug=`, `?chapter=`, `?stage=` from the query (see `useQueryParam`). The app loads `/home` first (`main/main.ts`).

| Route (`pages/`) | Purpose |
|---|---|
| `/home` | Library grid of series, search, create-series form (slug `^[a-z0-9][a-z0-9_-]*$`, spaces become `_`). |
| `/browse` | Pick a source, browse popular or search. |
| `/browse/series` | Series detail from a source; import step: choose destination series (existing or new), select chapters, register them (records number + source URL only; images are pulled later). |
| `/library/series` | Series overview: stat row, "Needs you" (review stops, failures, running), recent chapters. Cover backdrop. |
| `/library/series/chapters` | Chapter table (`ChaptersSection`), "Sync chapters", add-by-URL card. |
| `/library/series/cast` | `RegistryHealthCard` + `CharactersSection`. |
| `/library/series/narration` | `SeriesSettingsCard` (genre, tone, hints, narrator mode, person) + `StoryMemoryCard`. |
| `/library/series/videos` | Full recap player + `ChapterRangesSection` (upload-length videos); a notice lists chapters rendered with an older watermark. |
| `/library/series/settings` | Cover and end-credits cards, Video (text removal: keep the text / remove detected text), danger zone (delete requires typing the slug; server checks again). |
| `/library` | Redirects to `/home`, which is the library. |
| `/library/chapter` | Chapter workspace: pipeline sidebar plus at most one stage view. |
| `/library/editor` | Video editor: program monitor, timeline, bin, inspector. |
| `/assets` | Asset manager: every stored file, size, what references it, filters and paging. |
| `/activity` | Live runs (`ActiveRunsPanel`) and the durable `jobs` log (`jobs.listRecent`, 500 rows paged 25). |
| `/usage` | Model-call analytics from the `llm_calls` ledger (range, per model/task/chapter, calls table). |
| `/settings` | Appearance, Account, Providers (keys), Models (per-slot), Narrator voice (the app's default voice profile), Video watermark, Storage locations and the derived cache (size, Clear). |

`SeriesLayout` (`components/series/SeriesLayout.tsx`) is the chrome for every `/library/series/*` route: reads `?slug=`, loads the series once, renders breadcrumb, serif title and `PageTabs` (Overview, Chapters, Cast, Narration, Videos, Settings), and hands children the loaded series through a render prop. Each tab is its own route so it is linkable and owns only its own state (the previous single page held five tabs' state at once). `backdrop` paints the source's cover behind the overview.

### Chapter workspace (`pages/library/chapter.tsx`)

Three flex columns: the open view, the pipeline sidebar, and a spacer. With no view the spacer grows as much as the view column, centring the pipeline; opening a stage view collapses the spacer and slides the pipeline right. Which view is open lives in `?stage=` (built from `location.search`, not `router.query`, because under static export the query starts empty), so it survives reload and the trip to the editor. Views exist for `VIEWS = chunk, castId, narration, tts, video`.

| Stage view | Component | What the user does |
|---|---|---|
| chunk | `ChunkView` -> `RawImageBboxCanvas` (Canvas tab) / `FramingEditor` (Frames tab) | Fix panel boxes (V select, B draw, corner resize, arrow nudge, Delete, Esc, Ctrl+S) over the chapter's preview bands (loaded as they scroll into view; text-only panels are labelled); draw the rect the video frames (16:9, 4:5, 1:1, 9:16 presets with snapping), or Auto-frame with the frame model. |
| castId | `FaceGroupsSection` (+ `PanelCard`, `FaceBoxOverlay`, `FaceTagMenu`) | Name / ignore / reopen face groups, Auto-resolve, Regroup, click a face box to re-tag (the menu's face preview is a `/region` image). In dev builds only, Label speakers and Check text (`components/dev/`). |
| narration | `NarrationView` (+ `NameQuestions`) | Answer open name questions (the run resumes at voicing afterwards); read as synced lyrics (lit line at the middle, framed crops follow), edit a line (`narration.refreshPanel`); marks video stale. |
| tts | `TtsView` (+ `VoiceProfileEditor`, `useClipPlayer`) | Hear each line, see which were voiced with older settings, edit the series' voice (or follow the app default), preview a setting before saving. |
| video | `StagePane` + `<video>` + `EffectsDialog` | Watch, assign Ken Burns effects by pool. |

The page also shows "stale" notices in the sidebar: re-tagging faces raises "Character names changed" (action: re-run from Cast ID); editing narration raises "rendered video is out of date" (action: re-run video). Prev/next chapter keeps the page mounted, so per-chapter state is reset by an effect on `chapter?.id`.

`PipelineSidebar.nextStep()` decides the one primary button from where stages stand (an optional stage with no status is switched off, not pending): Pull chapter image (no image) -> Detect panels (no panels) -> Identify cast (castId not done) -> Continue to <stage> (runs the rest of the pipeline) -> a quiet "Run again from Cast ID" once complete (a finished chapter is re-run on purpose, never nudged: every stage costs model calls again). Re-chunk confirms because it replaces all panels. "Reset vision -> video" is a collapsed section with options to clear the chapter summary and the series narration tail.

## Components

| Group | Contents |
|---|---|
| `components/layout/` | `AppShell` (comic page: nav and page are two sheets on the `bg-table` table, the gap is the gutter), `Sidebar` (48 px icon rail that opens over the page on hover/focus; badge counts live runs on Activity), `NavUser` (shadcn NavUser pattern: settings, sign in/out), `Page` (`PageHeader`, `PageBody` with `narrow/default/wide`, `PageTabs`, `Section`), `BrandMark`, `UpdateBanner`. |
| `components/ui/` | shadcn primitives restyled to the language (alert-dialog, avatar, badge, button, card, checkbox, dialog, dropdown-menu, input, label, progress, select, sonner, table, textarea) plus app-specific `empty-state` (`EmptyState`, `Skeleton`, `LoadingState shape=rows|cards|covers|wide`), `stat` (`Stat`, `ProgressBar`), `pager` (0-based page, renders nothing when everything fits), `segmented` (`Segmented`, the pill radio group: theme, voice engine). |
| `components/chapter/` | The chapter workspace. Top level is its shell: `ChapterHeader` (compact, deliberately not `PageHeader`; SRT export, Edit video, prev/next), `PipelineSidebar`, `StageTimeline` (vertical stepper with a seal-stamp review checkpoint), `StagePane`, `EffectsDialog`. `views/`: one per stage view (`ChunkView`, `NarrationView` + `NameQuestions`, `TtsView`). `canvas/`: the raw-image box editor (`RawImageBboxCanvas`, `BboxToolbar`, `BboxOverlays`, `useBboxDrag`, `bboxGeometry`), also used by the editor page. `faces/`: Cast ID (`FaceGroupsSection`/`FaceGroupCard`, `PanelCard`, `FaceBoxOverlay` (percent-positioned boxes; named faces solid, abstentions show the would-be guess in parentheses), `FaceTagMenu` + `useFaceTagging`, `CropPreview`, `SpeakerOverlay` (dev only)). `framing/`: `FramingEditor`, `framingGeometry`. |
| `components/voice/` | `VoiceCard` (Settings → Narrator voice) and `VoiceProfileEditor`: engine, voices or speech model, speed and pause, per-emotion rows; each engine's own rows in `voice/engines/<id>.tsx`; the shared rows follow the engine's spec (`leans`), never its id. |
| `components/editor/` | `ProgramMonitor` (canvas compositor with Full/Half playback resolution and small bitmap/backdrop LRU caches), `previewCompositor` (canvas backend of `SceneSpec`), `usePlayback` (transport: playhead + audio, two clocks: narration `currentTime` wins when playing, a free clock covers the leading pause; ping-ponged audio elements preload the next clip; per-layer `<audio>` with drift tolerance 0.35 s), `EditorTimeline` (ruler, panel and narration tracks, draggable sound rows), `AssetBin` (imported audio, drag onto the timeline, music tagging), `EditorInspector`. |
| `components/series/` | `SeriesLayout` and `SeriesImage` at the top; one folder per series tab: `chapters/` (`ChaptersSection`, `AddChapterCard`), `cast/` (`CharactersSection` / `CharacterCard`, `RegistryHealthCard`), `narration/` (`NarrationSettingsCard`, `StoryMemoryCard`), `videos/` (`ChapterRangesSection` / `NewRangeCard` / `RangeCard`: create range, intro (`RangeIntro`: style, ask, direction, generate, edit lines, preview), generate/edit outro, render, thumbnail with live progress (`ThumbnailProgress`), SRT, download), `settings/` (`CoverAndCreditsCards`: `ThumbnailCard`, `EndCreditsCard`). |
| `components/account/` | `AccountGate`: full-page sign-in screen replacing the app for `signing_in`, `offline`, `device_limit`, `not_invited`, signed-out states; wraps the whole app in `_app`. |
| `components/models/` | `ModelDownloadDialog` (opens on a *state transition* into downloading/error/update_required, not on every tick; `update_required` is blocking), `ModelDownloadIndicator` (rail entry while downloading), `dialogState` (tiny external store so sibling components share open state). |
| `components/settings/` | `AccountCard` (email/plan, devices with Remove, sign out, telemetry toggle, unencrypted-storage warning), `ProvidersCard` (set/clear API keys; keys never come back out), `ModelsCard` (per-slot provider, model with catalog suggestions, thinking level, capability warnings from `unmetNeeds`, saved to DB, effective next stage), `WatermarkCard` (image or text mark, position, size, opacity, margin, previewed on a real frame with the export's own `markBox`). |
| Root `components/` | Only what several features show: `StageTile` (icon on a pastel tile, `muted` for pending), `ChapterStateBadge`, `ActiveRunsPanel`. Anything one feature owns lives in that feature's folder. |

## Hooks (`renderer/hooks/`)

| Hook | Purpose |
|---|---|
| `useQuery(fetch, deps, initial)` | The base every resource hook shares: `fetch` null until its key is known, `loading` only until the first answer for the current key (a refetch does not re-enter loading, so a list is not swapped for a spinner and loses its scroll), only the newest request may write, failures land in `error`, `refetch()` always resolves. |
| `useSeriesList/useSeries`, `useChapters`, `useChapter`, `usePanels`, `useCharacters`, `useChapterRanges`, `useAssets` (paged, main filters), `useAudioLayers`, `useMusicTracks` | Thin typed wrappers over `useQuery`. |
| `usePipelineRun(slug, chapter, {onComplete,onStageDone})` | Drives a chapter run. The backend is the source of truth: on mount it reads durable `pipeline.status` **and** live `activeRunForChapter` and re-attaches to a running run (so progress survives navigation). Subscribes to `pipeline.events` for one run, mirrors events into the stage list, toasts, and exposes `start(fromStage?)`, `startChunk()`, `cancel()`, `refreshStatus()`. A refused start (one run per chapter) re-syncs and adopts the live run. |
| `useActiveRuns` | App-wide snapshot (`activeRuns`) plus the unfiltered event stream; a run ending re-reads the snapshot. Feeds the sidebar badge, Activity and `useSeriesStages`. |
| `useSeriesStages(slug, chapters)` | Every chapter's latest stage status (`stagesForSeries`) with live runs overlaid as `running`; re-reads when this series' runs move. |
| `useThumbnailProgress` | Subscribes to `thumbnail.events({key})` and folds events into a per-step view. |
| `useClipPlayer` | One audio element shared by a list of lines (TTS view, voice previews): play one, the previous stops. |
| `useModelStatus`, `useAccountStatus` | Query once, then live updates from `models.events` / `account.events`. |
| `useQueryParam(name)` | Reads a query param; falls back to `location.search` because under `output: 'export'` `router.query` starts empty. |
| `usePending<K>()` | Which of several same-kind actions are in flight (a single `busy` boolean breaks with two). |
| `useCenteredItem`, `scrollToCenter` | Item crossing a scroller's middle (lyrics reader, carousels). |
| `useSourceCover` | Series cover from its source, cached per session, falling back to the generated thumbnail. |

## `lib/stages.ts`

Imports the real stage order from `main/pipeline/types.ts` (no drifting copy) and adds presentation: `STAGE_INFO` (`Record<ChapterStage, {label, does, icon}>`, so a new stage fails to compile until described), `stageLabel` (also labels job types the log can hold: scrape, thumbnail, music, castEnroll, panel_narration_refresh), `reviewAfter(stage)` (chunk always "Review panels"; castId "Review faces"), `stagesInPlay(stages)` (an optional stage counts only when main sent a status for it), and `chapterState(stages, {hasImage, complete})` which is the one status the header, the chapter table and the overview all show. Its rules: `complete` wins over the job log (chapters processed before a stage existed have holes in their history); the next step is judged after the *last* stage that ran, not at the first hole; a stopped-at-review chapter is `needsYou`; `castResolve` is excluded from "done" because it prepares the *next* chapter.

## Design language: "ink & paper" (`styles/globals.css`)

The app turns comic pages into a told story, so it is laid out like a printed page.

- **Sheets on a table.** White sheets (sidebar and page) on a warm `--table`; the gap is the panel gutter. Depth is surface steps and hairlines, not shadows.
- **Ink and one seal.** `--primary` (near black) is the main action and text. The single saturated colour is the seal `--brand` (vermilion `#d2472a`), reserved for what is running, review checkpoints, focus (`--ring`) and the logo. The comic art supplies every other colour. Semantic: `--destructive`, `--warning`, `--success`, `--info`.
- **Stage tiles.** `--st-<stage>` / `--st-<stage>-bg` with `.tile-<stage>` classes (chunk, castId, vision, narration, tts, clean, video, castResolve), one pastel per stage, identifiable by hue anywhere it appears. Dark mode derives the backgrounds with `color-mix`.
- **Type, three roles** (self-hosted `@fontsource-variable/*`): Figtree = machinery (controls, labels, tables); Newsreader (`opsz` build) = the story (titles via `.title-serif`, every line of narration); Geist Mono = ids, timecodes, model names. Base UI text is 13 px with tabular numerals.
- **Signature classes:** `.caption-box` (manhua caption: rectangular, warm `--caption`; narration, summaries and story memory sit in one and nothing else does; works on a div or textarea); `.order-tag` (inverse-ink panel number like a printed page number); `.screentone` (dot pattern for any slot with no image yet, used by `EmptyState`); `.squiggle` (masked hand-drawn wave taking `currentColor`: marks where a person steps into the pipeline, a review stop); `.section-label` (uppercase eyebrow); `.custom-scrollbar`.
- **Shape rules:** buttons and tabs are pills; `secondary` (the fill colour) is the everyday button; popovers use `rounded-xl shadow-lg`; loading states are skeletons shaped like the content (`LoadingState shape=`), not spinners; the sidebar is a 48 px rail that opens over the page.
- **Style with tokens** (`bg-background`, `text-muted-foreground`, `bg-fill`, `text-faint`, `bg-table`), not hardcoded colours. Tailwind v4 is CSS-first (`@theme inline`, `@source` globs; no `tailwind.config`).
- Chrome text is not selectable (`user-select: none` on html/body), but `input`, `textarea` and `[data-selectable]` are, so anything a user may copy (narration, paths) must carry it.

## Theme handling (`lib/theme.ts`)

Preference `light | dark | system` in `localStorage['narator.theme']` (per machine). `THEME_BOOT_SCRIPT` is a string injected in `_document` `<head>` that toggles `.dark` on `<html>` before first paint (it must not depend on the bundle having loaded). `setThemePref` writes, toggles the class and notifies listeners; `useTheme` follows `prefers-color-scheme` changes when the preference is `system`. `.dark` is the same token system inverted **and can scope a subtree**: the editor is always dark through a nested `.dark`, which is why `.dark` re-declares the `var(--foreground)`-based aliases (`--card-foreground`, `--secondary`, `--accent`, `--ring`, ...): aliases resolve where they are declared.

## shadcn usage

- Config is `apps/desktop/components.json`, beside the `package.json` that owns the renderer's deps, so `pnpm dlx shadcn@latest add <name>` run from `apps/desktop` installs into the right `package.json` and writes to `renderer/components/ui` (style `new-york`, lucide icons, aliases `@/components`, `@/lib/utils`, `@/hooks`).
- **CLI only. Never hand-write shadcn components.** Preview with `--dry-run` first, and stop `pnpm dev` first (adding edits `package.json`, which restarts Electron and kills a running stage).
- Registry components import `cn` from the `cn` npm package; `@/lib/utils` re-exports it so both paths work.
- After adding, restyle only the surfaces to the language (popovers `rounded-xl shadow-lg`, like `select.tsx`); keep the rest as upstream ships it.
- Custom (non-shadcn) primitives: `empty-state`, `stat`, `pager`.
- Lint scope is intentionally narrow: `pnpm lint` runs only `react-hooks/rules-of-hooks` and `exhaustive-deps` on `renderer/` because hand-written data-fetching hooks make a missing dependency a stale-data bug the type checker cannot see.

## Gotchas

- **Stale `renderer/.next`:** if the UI does not match the code, `rm -rf renderer/.next` and restart. Running `next build renderer` by hand poisons `.next` (dist dir is chosen by `NODE_ENV`); use `pnpm typecheck` instead.
- Under static export `router.query` is empty until hydration; always go through `useQueryParam` and build URLs from `window.location.search` when preserving params.
- The window is sandboxed (`sandbox: true`); the preload bridge works there because the built preload requires only `electron`. The client must never be created at module scope.
- Keep pure modules the renderer imports free of Node/Electron/DB imports; adding a value import from `~/` of anything else breaks the renderer bundle at build time, not in `pnpm typecheck` of main.
- `SeriesMedia.tsx`'s header comment still says the cover is the base layer for every range's part-badge thumbnail; ranges now generate their own image ([thumbnail](./stages/thumbnail.md)).
- `NavUser.tsx` carries a commented-out user label block.
