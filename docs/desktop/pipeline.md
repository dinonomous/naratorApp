# Pipeline orchestration

How the desktop app runs a chapter through its stages: the stage list, review stops, resume, background jobs and cancellation, progress events, the start gates, and chapter-range ("recap") videos. Platform context lives in [architecture](./architecture.md), [ipc](./ipc.md) and [data-and-storage](./data-and-storage.md); each stage has its own page under [stages/](./stages/).

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/pipeline/types.ts` | Import-free. `STAGE_ORDER`, `Stage`, `REVIEW_AFTER`, `CHAPTER_STAGES`, `StageRunContext`, `StageHandler`. The renderer value-imports it. |
| `apps/desktop/main/pipeline/run.ts` | `runChapterPipeline`: the sequential loop, resume computation, job rows, per-stage events, review pause. Holds the `handlers` table. |
| `apps/desktop/main/pipeline/stageQueue.ts` | `runInOrder` / `isQueueBusy` / `CONTINUITY_STAGES`: per-series FIFO for stages that read an earlier chapter's output. Import-free. |
| `apps/desktop/main/pipeline/jobRunner.ts` | Background runs: `startChapterRun`, `startChunkRun`, `cancelRun`, `listActiveRuns`, the in-memory `activeRuns` map and the event bus. |
| `apps/desktop/main/pipeline/routers/pipeline.ts` | tRPC `pipeline.*`: run, runChunk, reset, cancel, status queries, the `events` subscription. Owns the start gates. |
| `apps/desktop/main/pipeline/routers/jobs.ts` | tRPC `jobs.listRecent`: read-only view of the `jobs` log for the Activity page. |
| `apps/desktop/main/pipeline/routers/chapterRanges.ts` | tRPC `chapterRanges.*`: recap videos that concatenate several chapter videos, plus outro, thumbnail, SRT. |
| `apps/desktop/main/features/library/chapterMaintenance.ts` | `clearDownstreamOutputs` (used by reset) and `deleteChapterCascade`; takes the stage list as an argument because library must not import `pipeline/`. |
| `apps/desktop/main/shared/db/repository/jobs.ts` | Job row lifecycle (`createJob`, `markRunning/Done/Failed/Cancelled`, `listLatestJobsForEntity`). |
| `apps/desktop/renderer/hooks/usePipelineRun.ts` | The renderer half: attaches to a run, mirrors events into a stage timeline. See [renderer](./renderer.md). |

## The stage list

```ts
STAGE_ORDER = ['castId', 'vision', 'narration', 'tts', 'video']
CHAPTER_STAGES = ['chunk', ...STAGE_ORDER]   // what the UI timeline shows
REVIEW_AFTER = { 'castId' }                  // a run stops here
```

| Stage | Feature page | Reads | Writes |
|---|---|---|---|
| `chunk` (own run, not in `STAGE_ORDER`) | [chunking](./stages/chunking.md) | raw chapter image asset | `panels` (bbox only), `chapters.panelCount/status='chunked'` |
| `castId` | [cast](./stages/cast.md) | panels, cast gallery | `panel_faces`, `face_groups` |
| `vision` | [vision](./stages/vision.md) | panels, `panel_faces` names | `vision_results` |
| `narration` | [narration](./stages/narration.md) | `vision_results`, cast, story memory | `narration_results`, `chapter_summaries`, `story_state` |
| `tts` | [tts](./stages/tts.md) | `narration_results` | `audio_results` + scratch wav in `storage/tmp` |
| `video` | [video](./stages/video.md) | panels, narration, audio, `audio_layers` | chapter video asset, `artifacts`, `chapters.videoAssetId/status='complete'`, series `full_recap` |

Not in the list, by design:

- **`chunk`** is deliberately outside the execution loop. A re-chunk deletes every panel and with it the boxes a person corrected by hand, so it must never be resumed into automatically. It is still a `jobs` row and still shown on the timeline, hence `CHAPTER_STAGES`.
- **`music`** is *disabled*: `musicStage` exists (`apps/desktop/main/features/music/musicStage.ts`) but is commented out of `handlers` in `run.ts` and absent from `STAGE_ORDER`. Music is placed by the editor's Score button (`music.score`) instead. See [music](./stages/music.md). (`CLAUDE.md` still describes it as sitting after `tts` in `STAGE_ORDER`; that is stale.)
- **`castEnroll`** is gone entirely (only a leftover value in the `jobs.type` enum and a Activity label remain). The registry now grows from face groups.
- **Thumbnail** and **outro** are standalone on-demand generators, not stages ([thumbnail](./stages/thumbnail.md)).

`castResolve` is not a stage: it is narration's side step (`pipeline/run.ts`). It needs only the narration and its only consumer is the *next* chapter's `castId`, so it finishes inside the stage that feeds it, never fails it, and never waits behind tts and video. Stage events also carry a `notice` type — toasts for what it named.

## Journey of a chapter

```mermaid
flowchart TD
  A[Chapter row + raw image<br/>sources / scrape] --> B[chunk<br/>own run]
  B -->|panels rows| C[castId]
  C -->|panel_faces, face_groups| P{{pause: review faces}}
  P -->|user presses Continue| D[vision]
  D -->|vision_results| E[narration]
  E -.side step, same stage.-> H[castResolve]
  H -->|cast_members, refs<br/>panel_faces.name| I((next chapter's castId))
  E -->|narration_results<br/>chapter_summaries, story_state| F[tts]
  F -->|audio_results + tmp wav| G[video]
  G -.editor.-> M[music.score<br/>audio_layers]
```

`chunk` also stops for review by construction (it is a separate run, and the UI tells the user to fix boxes before continuing).

## Running a chapter: `runChapterPipeline`

`apps/desktop/main/pipeline/run.ts` runs `STAGE_ORDER.slice(startIdx)` strictly in sequence:

1. Look the chapter up (`getChapterByNumber`); throw if unknown.
2. `computeStartIndex`:
   - explicit `fromStage` wins;
   - otherwise take the latest `jobs` row per stage for this chapter and start at the **first stage whose latest job is not `done`**; if all are done, start at 0. `cancelled`/`failed`/`pending` all count as "needs to run".
3. For each stage: abort check, `createJob` (append-only log), emit `start`, then either run directly or, for continuity stages, through `runInOrder`.
4. The stage body is `handlers[stage](ctx)` wrapped in `withUsageScope({seriesSlug, chapterNumber, stage}, ...)` so every model call in `llm_calls` is attributed to the chapter.
5. On error: if the signal is aborted the job becomes `cancelled` and the run returns `cancelled`; otherwise `markFailed`, emit `failed`, `track('stage_failed', ...)` (telemetry, error class only) and return `failed`. Failure stops the run; nothing later is attempted.
6. On success: `markDone`, emit `done`, `track('stage_completed', ...)`.
7. **Review stop:** if the stage is in `REVIEW_AFTER` and is not the last stage, return `{ status: 'done', pausedAfter: stage }`. The next run resumes at the stage after it (via step 2, because that job is `done`).

`StageRunContext` gives each handler `chapterId`, `seriesSlug`, `chapterNumber`, an `AbortSignal` and `onProgress(current, total, message?)`. Cooperative cancellation: handlers check `ctx.signal` and throw `Error('cancelled')`.

### Per-series continuity queue

Chapters are started independently (one run each), so chapter 27's vision would otherwise overlap chapter 26's. `CONTINUITY_STAGES = {vision, narration}` (castResolve runs inside narration's turn) are serialized per series with a promise chain keyed `"<slug>:<stage>"` (`runInOrder`):

- narration reads story memory and writes it back at the end; concurrent chapters would both read the pre-26 state and the later write wins.
- vision's names come from the cast gallery earlier chapters grow.
- castResolve checks the registry for a name, then awaits, then inserts; two chapters naming the same newcomer would fork it.
- `castId`, `tts`, `video` only touch their own chapter's rows and stay parallel (chapter 26 renders while 27 narrates).

The queue is FIFO in the order the user pressed Run, *not* lowest chapter number first: strict number ordering would deadlock when a chapter is skipped. The chain does not break on a failed task, and drops its key when the last task finishes. If the queue is busy the run emits a `progress` event `queued — another chapter is in <stage>`.

## Background runs and cancellation: `jobRunner.ts`

`startRun` is the shared skeleton for the whole pipeline (`startChapterRun`) and for chunk (`startChunkRun`, which calls `runChunkStage` directly and synthesizes its own start/done/failed events).

- **One run per chapter.** A second start throws `TRPCError CONFLICT` (a duplicate would pay for every model call twice; a chunk run deletes panels a pipeline is working on).
- State lives in the in-memory `activeRuns: Map<runId, ActiveRun>` (`AbortController`, status, `lastStage`, and the last `current/total/message`). This is the **only** place the within-stage counter exists; the `jobs` table records only pending/running/done/failed/cancelled. That is why a remounted renderer reads `activeRuns` / `activeRunForChapter` instead of the jobs log.
- Finished runs stay queryable for 10 minutes; pruning happens on each start, no timer.
- `cancelRun(runId)` calls `controller.abort()` (returns false if unknown or finished). Stages notice the signal; `runChapterPipeline` then marks the current job `cancelled`.
- Runs die with the process. At startup `reclaimOrphanedRunningJobs()` (`main/main.ts`, after migrations, before anything reads stage status) marks every leftover `running` job `failed` with "Interrupted — the app stopped while this stage was running."; resume already treats any non-`done` latest status as needing a rerun.

### Events

`PipelineEvent` types: `stage-start`, `stage-progress`, `stage-done`, `stage-failed`, `run-complete`, `run-cancelled`, `run-failed`. `run-complete` carries `stage` when the run stopped at a review checkpoint ("Paused after castId for review"). The bus is a Node `EventEmitter`; `pipeline.events` is an `observable` subscription filtered by optional `runId`. A new stage resets `current/total` so the next stage does not render a full bar.

## tRPC surface (`pipeline.*`)

| Procedure | Behavior |
|---|---|
| `run({seriesSlug, chapterNumber, fromStage?})` | Gates, then `startChapterRun`; returns `{runId}`. |
| `runChunk({seriesSlug, chapterNumber})` | Gates, then `startChunkRun`. |
| `reset({chapterId, clearSummary?, clearRecentChunks?})` | Refused while a run is active. `clearDownstreamOutputs(chapterId, STAGE_ORDER, ...)`. |
| `cancel({runId})` | `{cancelled: boolean}`. |
| `runStatus({runId})` | In-memory only; NOT_FOUND after restart or 10 min. |
| `activeRuns()` / `activeRunForChapter(...)` | Snapshot for re-attach (null when idle). |
| `status({seriesSlug, chapterNumber})` | Durable per-stage status from `jobs`, in `CHAPTER_STAGES` order, missing = `pending`. |
| `stagesForSeries(slug)` | Every chapter's latest status per stage in one statement (chapter table strip, "Needs you"). |
| `events({runId?})` | Subscription. |

`jobs.listRecent({limit})` (`pipeline/routers/jobs.ts`) joins each job to a readable series/chapter/panel for the Activity page.

### Gates at run start

Both `run` and `runChunk` call, in order:

1. `requireSignedIn()` (`apps/desktop/main/features/account/session.ts`): throws `Sign in to Narator first.` when auth is required (packaged builds, or `NARATOR_AUTH=on`) and the session is not `signed_in`.
2. `requireModelsReady()` (`apps/desktop/main/features/models/store.ts`): only active when models are delivered remotely; throws if signed out or `update_required`. It deliberately does *not* check a specific model: an unready model surfaces later as that stage's own error from `resolveModelSource`, so a chunk waiting on the YOLO model does not block stages needing other models.

A separate, looser gate (`requireAccountForPaidCall`) is injected into `getApiKey()` and covers every paid call mid-run; see [account-and-telemetry](./account-and-telemetry.md), [ml-and-models](./ml-and-models.md) and [llm-and-settings](./llm-and-settings.md).

### Reset

`clearDownstreamOutputs` deletes, for the chapter: face groups, and for every panel its vision/narration/audio results **and `panel_faces`** and the scratch wav; the chapter's `artifacts`, video asset (`deleteAsset`); optionally chapter summaries and the series story `recentChunks`. It sets the chapter `status: 'pending'` and inserts a fresh `pending` job for each stage in `STAGE_ORDER` so the next `run` resumes from the top (`castId`).

## Chapter ranges and recap videos (`chapterRanges.ts`)

A **range** (`chapter_ranges` row, `chapterIdsJson`) groups already-rendered chapter videos into one upload-length video. It never renders from panels.

| Procedure | Notes |
|---|---|
| `list(slug)` / `update` / `remove` | `withUrl` adds `videoUrl`, `thumbnailUrl`, `chapterNumbers`. `remove` deletes the video and thumbnail assets. |
| `create({seriesSlug, chapterIds, label?})` | Every member must belong to the series and already have `videoAssetId`. Label defaults to `Chapter N` / `Chapters a-b`. |
| `generateOutro(id)` | One LLM call (`features/video/outro.ts`, `general` slot) writing the end-credits pivot line from the last non-empty narration of the last chapter. Stored in `outroText` for the user to review before it is ever voiced. |
| `render(id)` | Sets status `rendering`; if the range has `outroText` **and** the series has `endCreditsAssetId`, synthesizes the outro (`synthesizeAdHocAudio(text, 'hype', 0.7)`) and builds an end-credits clip (`renderEndCredits`); then `rebuildFullRecapVideo(paths, tmp)` (audio-aligned stream-copy concat, filter re-encode fallback) and `replaceAsset`. Missing outro or end-credits just yields a plain range video. Status `complete` or `failed`. Re-runnable: replaces, never appends. |
| `generateThumbnail({id, label?, userPrompt?})` | `generateThumbnailImage` over the members ([thumbnail](./stages/thumbnail.md)); `userPrompt` is saved on the range first. ~30 s, three model calls, explicit button. |
| `saveSrt(id)` | Concatenates each chapter's cues shifted by the *measured* video length of the chapters before it; adds an outro cue only when the rendered file actually has a segment after the chapters. Native save dialog. |

The per-chapter `video` stage ends by calling `rebuildFullRecap(seriesSlug)` (all chapters with a video, in order) into the series `full_recap` artifact; `chapters.remove` calls it too and also drops emptied ranges.

## Gotchas

- Adding a stage: entry in `STAGE_ORDER`, handler in `run.ts`, a `tile-<stage>` class in `globals.css`, an entry in `renderer/lib/stages.ts` `STAGE_INFO` (a `Record<ChapterStage, ...>`, so it fails to compile until present), and the `jobs.type` enum. See the `add-pipeline-stage` skill.
- `pipeline.reset` also wipes `panel_faces` (Cast ID output), although the UI copy (`PipelineSidebar`) says "Panels and faces are kept". Known inconsistency: `clearPanelResults` drops `panel_faces` because they FK into panels, and the face groups go first.
- A stage that throws on the last retry must actually throw (video does). Returning normally marks the job `done` and the UI shows green with no output.
- Anything that starts, resets or refuses a run belongs in `pipeline/`, not `library/`.
- Progress is best-effort: `ctx.onProgress` is the only channel; do not write counters to the DB.
- Editing `main/` while `pnpm dev` runs restarts Electron and kills in-flight stages; check `pipeline.activeRuns` first.
