# Pipeline orchestration

How the desktop app runs a chapter through its stages: the stage list, review stops, resume, background jobs and cancellation, progress events, the start gates, and chapter-range ("recap") videos. Platform context lives in [architecture](./architecture.md), [ipc](./ipc.md) and [data-and-storage](./data-and-storage.md); each stage has its own page under [stages/](./stages/).

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/pipeline/types.ts` | Import-free. `STAGE_ORDER`, `Stage`, `REVIEW_AFTER`, `CHAPTER_STAGES`, `OPTIONAL_STAGES`, `stageEnabled`, `StageRunContext`, `StageHandler`. The renderer value-imports it. |
| `apps/desktop/main/pipeline/runStages.ts` | `runStages`: the sequential loop, resume computation, job rows, per-stage events, review pauses. Its dependencies (handlers, telemetry, usage scope, `enabled`, `pauseAfter`) are injected, so `tools/checks/runStages.check.ts` runs it with stub stages. |
| `apps/desktop/main/pipeline/run.ts` | `runChapterPipeline`: binds `runStages` to the real `handlers` table, telemetry, the usage ledger, the optional-stage rule and the name-question pause. |
| `apps/desktop/main/pipeline/stageQueue.ts` | `runInOrder` / `isQueueBusy` / `CONTINUITY_STAGES`: per-series FIFO for stages that read an earlier chapter's output. Import-free. |
| `apps/desktop/main/pipeline/jobRunner.ts` | Background runs: `startChapterRun`, `startChunkRun`, `cancelRun`, `listActiveRuns`, the in-memory `activeRuns` map and the event bus. |
| `apps/desktop/main/pipeline/routers/pipeline.ts` | tRPC `pipeline.*`: run, runChunk, reset, cancel, status queries, the `events` subscription. Owns the start gates. |
| `apps/desktop/main/pipeline/routers/jobs.ts` | tRPC `jobs.listRecent`: read-only view of the `jobs` log for the Activity page. |
| `apps/desktop/main/pipeline/routers/chapterRanges.ts` | tRPC `chapterRanges.*`: recap videos that concatenate several chapter videos, plus intro, outro, thumbnail, SRT. |
| `apps/desktop/main/pipeline/routers/chapterTags.ts` | tRPC `chapterTags.*`: a chapter's name tags and the questions left for a person (plan 18). Here because answering touches cast, narration and the run. |
| `apps/desktop/main/features/library/chapterMaintenance.ts` | `clearDownstreamOutputs` (used by reset) and `deleteChapterCascade`; takes the stage list as an argument because library must not import `pipeline/`. |
| `apps/desktop/main/shared/db/repository/jobs.ts` | Job row lifecycle (`createJob`, `markRunning/Done/Failed/Cancelled`, `listLatestJobsForEntity`). |
| `apps/desktop/renderer/hooks/usePipelineRun.ts` | The renderer half: attaches to a run, mirrors events into a stage timeline. See [renderer](./renderer.md). |

## The stage list

```ts
STAGE_ORDER = ['castId', 'vision', 'narration', 'tts', 'clean', 'video']
CHAPTER_STAGES = ['chunk', ...STAGE_ORDER]   // what the UI timeline shows
REVIEW_AFTER = { 'castId', 'vision' }       // a run always stops here
OPTIONAL_STAGES = { 'clean' }                // runs only while the series has it on
```

| Stage | Feature page | Reads | Writes |
|---|---|---|---|
| `chunk` (own run, not in `STAGE_ORDER`) | [chunking](./stages/chunking.md) | the chapter image strips | `panels` (bbox, and `autoTrimBbox` from the frame model when it is installed), `chapters.panelCount/status='chunked'` |
| `castId` | [cast](./stages/cast.md) | panels, cast gallery | `panel_faces`, `face_groups`, `panel_bubbles`, `panels.textOnly`, `panels.autoTrimBbox` where still null |
| `vision` | [vision](./stages/vision.md) | panels, `panel_faces` names and `#N` group labels | `vision_results` (text-only panels read by OCR, model `ocr/ppocr-en`) |
| `narration` | [narration](./stages/narration.md) | `vision_results`, cast, story memory | `narration_results` (`text` + `template`), `chapter_tags`, then castResolve, then `chapter_summaries`, `story_state` |
| `tts` | [tts](./stages/tts.md) | `narration_results`, the series' voice profile | `audio_results` + scratch wav in `storage/tmp` |
| `clean` (optional) | [cleaning](./stages/cleaning.md) | panels that became clips, `panel_bubbles`, `panel_faces` | nothing in the DB: the cleaned-frame cache under `storage/cache/clean/` |
| `video` | [video](./stages/video.md) | panels, narration, audio, `audio_layers`, cleaned frames, the watermark setting | chapter video asset, `chapters.videoAssetId/videoWatermark/status='complete'` |

Not in the list, by design:

- **`chunk`** is deliberately outside the execution loop. A re-chunk deletes every panel and with it the boxes a person corrected by hand, so it must never be resumed into automatically. It is still a `jobs` row and still shown on the timeline, hence `CHAPTER_STAGES`.
- **`music`** is *disabled*: `musicStage` exists (`apps/desktop/main/features/music/musicStage.ts`) but is commented out of `handlers` in `run.ts` and absent from `STAGE_ORDER`. Music is placed by the editor's Score button (`music.score`) instead. See [music](./stages/music.md).
- **`castEnroll`** is gone entirely (only a leftover value in the `jobs.type` enum and a Activity label remain). The registry now grows from face groups.
- **Thumbnail**, **intro** and **outro** are standalone on-demand generators, not stages ([thumbnail](./stages/thumbnail.md), [video](./stages/video.md#range-intro-plan-22)).

**Optional stages.** `clean` runs only while `series.remove_text` is not `off` (`stageEnabled`). Switched off, it is not run, gets no `jobs` row, is skipped when working out where a run resumes, and is left out of every status sent to the renderer. That last point is the renderer's whole rule: an optional stage is in play iff it has a status (`renderer/lib/stages.ts` `stagesInPlay`).

`castResolve` is not a stage: it is narration's side step (`pipeline/run.ts`). It needs only the narration, so it finishes inside the stage that feeds it, never fails it, and never waits behind tts and video. It decides the chapter's name tags (name, ignore or ask) and enrols names for the *next* chapter's `castId`. Then `finalizeNarrationMemory` writes story memory from the **rendered** text, so no `{#3}` tag ever leaves its chapter. Stage events also carry a `notice` type — toasts for what it named and how many questions it left.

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
  H -->|chapter_tags| Q{{pause while a name question is open}}
  Q -->|answered in the Narration view| F[tts]
  E -->|narration_results<br/>chapter_summaries, character_notes| F
  F -->|audio_results + tmp wav| K[clean<br/>optional]
  K -->|cleaned frames, cache| G[video]
  G -.editor.-> M[music.score<br/>audio_layers]
```

`chunk` also stops for review by construction (it is a separate run, and the UI tells the user to fix boxes before continuing).

## Running a chapter: `runChapterPipeline`

`runStages` (`apps/desktop/main/pipeline/runStages.ts`, bound by `run.ts`) runs `STAGE_ORDER.slice(startIdx)` strictly in sequence:

1. Look the chapter up (`getChapterByNumber`); throw if unknown.
2. `computeStartIndex`:
   - explicit `fromStage` wins;
   - otherwise take the latest `jobs` row per stage for this chapter and start at the **first enabled stage whose latest job is not `done`**; if all are done, start at 0. `cancelled`/`failed`/`pending` all count as "needs to run". A switched-off optional stage is skipped here.
3. For each stage: abort check, skip it if switched off for this series (no job row, no event), `createJob` (append-only log), emit `start`, then either run directly or, for continuity stages, through `runInOrder`.
4. The stage body is `handlers[stage](ctx)` wrapped in `withUsageScope({seriesSlug, chapterNumber, stage}, ...)` so every model call in `llm_calls` is attributed to the chapter.
5. On error: if the signal is aborted the job becomes `cancelled` and the run returns `cancelled`; otherwise `markFailed`, emit `failed`, `track('stage_failed', ...)` (telemetry, error class only) and return `failed`. Failure stops the run; nothing later is attempted.
6. On success: `markDone`, emit `done`, `track('stage_completed', ...)`.
7. **Review stop:** if the stage is in `REVIEW_AFTER`, or `pauseAfter(stage, chapterId)` says so, and it is not the last stage, return `{ status: 'done', pausedAfter: stage }`. The next run resumes at the stage after it (via step 2, because that job is `done`). `pauseAfter` is true after narration while the chapter has an open name question (`chapter_tags.status = 'question'`), so nothing is voiced with a name a person still has to choose.

`StageRunContext` gives each handler `chapterId`, `seriesSlug`, `chapterNumber`, an `AbortSignal` and `onProgress(current, total, message?)`. Cooperative cancellation: handlers check `ctx.signal` and throw `Error('cancelled')`.

### Per-series continuity queue

Chapters are started independently (one run each), so chapter 27's narration would otherwise overlap chapter 26's. `CONTINUITY_STAGES = {narration}` (castResolve runs inside narration's turn) is serialized per series with a promise chain keyed `"<slug>:<stage>"` (`runInOrder`):

- narration reads story memory and writes it back at the end; concurrent chapters would both read the pre-26 state and the later write wins.
- castResolve checks the registry for a name, then awaits, then inserts; two chapters naming the same newcomer would fork it.
- `castId`, `vision`, `tts`, `clean`, `video` only touch their own chapter's rows and stay parallel (chapter 26 renders while 27 narrates, and 27's vision starts without waiting for 26's narration). castId's cast-gallery read is best-effort: a face missed before an earlier chapter's castResolve enrolled that person stays a `#N` group, named from this chapter's prose.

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
| `status({seriesSlug, chapterNumber})` | Durable per-stage status from `jobs`, in `CHAPTER_STAGES` order, missing = `pending`. A switched-off optional stage is not listed. |
| `stagesForSeries(slug)` | Every chapter's latest status per stage in one statement (chapter table strip, "Needs you"). An enabled optional stage with no job is spelled out as `pending`; a disabled one is dropped. |
| `events({runId?})` | Subscription. |

`jobs.listRecent({limit})` (`pipeline/routers/jobs.ts`) joins each job to a readable series/chapter/panel for the Activity page.

### Name tags (`chapterTags.*`)

| Procedure | Behavior |
|---|---|
| `list(chapterId)` | Every tag, open questions first, each with its candidates, evidence, and the panels and lines it appears in (the tag's words marked `‹…›`). |
| `answer({chapterId, answers: [{tag, name \| null}]})` | Refused while a run is active on the chapter. A name on a tag with a face group names the group the way a click does (`nameGroup`, so the next castId knows the person); null marks it nameless (the group is ignored). Then the chapter's text is re-rendered once, its summary rewritten once, and if the chapter was already voiced a pending `tts` job is added so the next run resumes there. |

Naming or ignoring a face group from the Cast ID view updates its tag too (`castResolve.syncGroupTag`). See [narration](./stages/narration.md#name-tags-plan-18).

### Gates at run start

Both `run` and `runChunk` call, in order:

1. `requireSignedIn()` (`apps/desktop/main/features/account/session.ts`): throws `Sign in to Narator first.` when auth is required (packaged builds, or `NARATOR_AUTH=on`) and the session is not `signed_in`.
2. `requireModelsReady()` (`apps/desktop/main/features/models/store.ts`): only active when models are delivered remotely; throws if signed out or `update_required`. It deliberately does *not* check a specific model: an unready model surfaces later as that stage's own error from `resolveModelSource`, so a chunk waiting on the YOLO model does not block stages needing other models.

A separate, looser gate (`requireAccountForPaidCall`) is injected into `getApiKey()` and covers every paid call mid-run; see [account-and-telemetry](./account-and-telemetry.md), [ml-and-models](./ml-and-models.md) and [llm-and-settings](./llm-and-settings.md).

### Reset

`clearDownstreamOutputs` deletes, for the chapter: face groups, name tags, and for every panel its vision/narration/audio results **and `panel_faces`** and the scratch wav; the chapter's `artifacts`, video asset (`deleteAsset`); optionally chapter summaries and the series story `recentChunks`. It sets the chapter `status: 'pending'` and inserts a fresh `pending` job for each stage in `STAGE_ORDER` so the next `run` resumes from the top (`castId`).

## Chapter ranges and recap videos (`chapterRanges.ts`)

A **range** (`chapter_ranges` row, `chapterIdsJson`) groups already-rendered chapter videos into one upload-length video. It never renders from panels.

| Procedure | Notes |
|---|---|
| `list(slug)` / `update` / `remove` | `withUrl` adds `videoUrl`, `thumbnailUrl`, `chapterNumbers`. `remove` deletes the video and thumbnail assets. |
| `create({seriesSlug, chapterIds, label?})` | Every member must belong to the series and already have `videoAssetId`. Label defaults to `Chapter N` / `Chapters a-b`. |
| `generateIntro({id, style?, ask?, direction?})` | One `general`-slot graph run (`features/video/intro.ts`) writes the cold-open script; style/ask/direction are saved first. Saved for review and switches the intro on; nothing is voiced. See [video](./stages/video.md#range-intro-plan-22). |
| `previewIntro(id)` | Renders only the intro (cached on `intro_key`, so the range render reuses it) for the card's player. |
| `generateOutro(id)` | One LLM call (`features/video/outro.ts`, `general` slot) writing the end-credits pivot line from the last non-empty narration of the last chapter. Stored in `outroText` for the user to review before it is ever voiced. |
| `render(id)` | Sets status `rendering`; while `introEnabled`, prepends the rendered intro (skipped with a warning when no usable hook lines remain) and records its key in `videoIntroKey`; if the range has `outroText` **and** the series has `endCreditsAssetId`, synthesizes the outro (`synthesizeAdHocAudio(text, 'hype', 0.7, {seriesSlug})`, so in the series' voice) and builds an end-credits clip (`renderEndCredits`); then `rebuildFullRecapVideo(paths, tmp)` (video stream-copied and only audio re-encoded when every input shares one video format; filter re-encode fallback) and `replaceAsset`. Missing outro or end-credits just yields a plain range video. Status `complete` or `failed`. Re-runnable: replaces, never appends. |
| `generateThumbnail({id, label?, userPrompt?})` | `generateThumbnailImage` over the members ([thumbnail](./stages/thumbnail.md)); `userPrompt` is saved on the range first. ~30 s, three model calls, explicit button. |
| `saveSrt(id)` | Concatenates each chapter's cues shifted by the *measured* video length of the chapters before it (and of the intro, whose own cues lead); adds an outro cue only when the rendered file actually has a segment after the chapters. Refused when the intro changed after the video was rendered (`videoIntroKey !== introKey`). Native save dialog. |
| `update` | Also takes the intro fields: `introEnabled`, `introStyle`, `introAsk`, and the creator's edited beats (checked by `normalizeScript` against the range as it is now; a line that would be dropped is refused with the reason). |

The series' full recap is not rebuilt by the `video` stage or by `chapters.remove`. `fullRecap.render` (`pipeline/recapRender.ts`) builds it on request, `fullRecap.cancel` stops it, and `fullRecap.status` reports `idle|rendering|complete|failed` plus whether it is out of date. Range renders and the recap share `pipeline/renderLock.ts`: one render per range or series at a time, and `chapterRanges.cancelRender` / `fullRecap.cancel` stop it; a Stop leaves the previous video in place.

## Gotchas

- Adding a stage: entry in `STAGE_ORDER`, handler in `run.ts` (and `OPTIONAL_STAGES` + `stageEnabled` if a series can switch it off), a `tile-<stage>` class in `globals.css`, an entry in `renderer/lib/stages.ts` `STAGE_INFO` (a `Record<ChapterStage, ...>`, so it fails to compile until present), and the `jobs.type` enum. See the `add-pipeline-stage` skill.
- `pipeline.reset` also wipes `panel_faces` (Cast ID output): `clearPanelResults` drops them because they FK into panels, and the face groups go first. The Reset dialog says so.
- A stage that throws on the last retry must actually throw (video does). Returning normally marks the job `done` and the UI shows green with no output.
- Anything that starts, resets or refuses a run belongs in `pipeline/`, not `library/`.
- Progress is best-effort: `ctx.onProgress` is the only channel; do not write counters to the DB.
- Editing `main/` while `pnpm dev` runs restarts Electron and kills in-flight stages; check `pipeline.activeRuns` first.
