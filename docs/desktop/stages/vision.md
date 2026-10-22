# Vision

Sends each chapter's panels, in batches, to a vision-capable LLM and stores structured per-panel facts (dialogue, scene, continuity, environment) that narration then works from; a [pipeline](../pipeline.md) stage that runs after `castId`.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/vision/vision.ts` | `visionStage`: reads text-only panels locally, crops/encodes the rest, wires the graph, persists, applies the failure threshold. |
| `apps/desktop/main/features/vision/textOnly.ts` | `readTextOnlyPanels`: OCR for panels that are only lettering. |
| `apps/desktop/main/ml/ppocr.ts`, `ocrDecode.ts`, `workers/cleaning.worker.ts` | The PP-OCRv5 detector + English recognizer passes, CTC decode, line merging and reading order (`joinLines`). |
| `apps/desktop/main/features/vision/graph.ts` | The LangGraph: concurrent batch fan-out, tail retry, finalize. Deps injected; runs under plain node. |
| `apps/desktop/main/features/vision/panelVision.ts` | The system prompt (`PANEL_VISION_SYSTEM`), the zod schema, `buildBatchParts`. Import-free but zod. |
| `apps/desktop/main/shared/llm/imageEncoding.ts` | `encodePanelImage`: downscale by width, JPEG, composite face-name tags. |
| `apps/desktop/main/shared/media/panelAnnotate.ts` | `panelFacesToTags` / `buildFaceTagSvg`: the name-tag overlay (names, or `#N` group labels). |
| `apps/desktop/main/shared/media/panelImage.ts` | `panelCropFile`: the live panel crop. |
| `apps/desktop/main/shared/db/repository/visionResults.ts` | `insertVisionResult` (replace-per-panel), `listLatestVisionResultsByChapter`. |
| `apps/desktop/main/core/config.ts` | `panelVisionBatchSize`, `visionConcurrency`, `panelMaxPx`. |

## What it does and why

The narrator never sees the page. Everything the viewer learns comes from what vision writes, so the prompt is organized around what a listener needs, in priority order: (1) what is said and by whom, (2) what the panel is built around and the expressions, (3) what changed since the previous panel, (4) where and how it should feel.

Output per panel (`vision_results`): `scene`, `continuity`, `environment`, `characterDialogue` (one string, one line per piece of text, speaker first, e.g. `Rhea (thinking): "..."` or `#3: "..."`), `isMeaningful`, `extractionFailed`, `skipReason`, and the `model` used (`ocr/ppocr-en`, `TEXT_ONLY_MODEL`, for a panel read by OCR). `panel_id` in the model's JSON is the panel's `panelIndex`.

## Inputs -> outputs

| | |
|---|---|
| Reads | `panels` (sorted by `panelIndex`, with castId's `textOnly`), `panel_faces` (named faces, and unnamed faces in an undecided group as `#N`), `panel_bubbles`, the chapter image via live crop. |
| LLM | `new LLMService({ slot: 'vision' })` (provider/model/thinking/key from Settings, see [llm-and-settings](../llm-and-settings.md)). |
| Writes | `vision_results`, one row per panel (`insertVisionResult` deletes the panel's old row first, so re-running replaces). |

## Flow

```mermaid
flowchart LR
  S[START] -- "Send per batch<br/>(maxConcurrency=VISION_CONCURRENCY)" --> A[analyze x N]
  A --> R[retryFailed<br/>sequential, once]
  R --> F[finalize<br/>placeholders for what still failed]
  F --> E[END]
```

0. **Slot first, then OCR.** The `vision` `LLMService` is constructed before anything else so an unset slot fails before any work. Then `readTextOnlyPanels` reads the text-only panels locally (see below) and writes their rows; batches are planned over the rest, so a batch's context image is the previous *drawn* panel. A chapter of nothing but text runs no batch.
1. **Plan** (`planBatches`): batches of `panelVisionBatchSize` (6) panels. Batch k gets the **last panel of batch k-1 as a CONTEXT image**, not that batch's output. That is what makes batches independent and concurrent while the seam panel still sees what led in.
2. **`analyze` node** (one LangGraph `Send` per batch): crop and encode each panel (`panelCropFile` -> `encodePanelImage`, then delete the temp file), sort by id, encode the context panel, then call `analyzeBatch`. A panel that cannot be cropped gets a placeholder (`Image file not found`). The node never throws except for `cancelled` (one throwing Send task would fail the whole superstep).
3. `analyzeBatch`: content parts are the system prompt then `buildBatchParts` (preamble, optional `CONTEXT: Panel N (do not return)` + image, then for each panel a label text followed *directly* by its image, then a tail line demanding one JSON object with a `panels` array). `generateParsedWithContent` is given an `accept` predicate requiring **every panel id of the batch back by id** (a count check is insufficient once a context panel rides along: an entry for it plus a dropped real panel would pass; `{"panels": []}` fails too). Omitted panels become `LLM omitted panel` placeholders.
4. **`retryFailed`**: whole-batch failures are *held*, not written. After the fan-out finishes they are re-run once, one at a time, so a 429 burst costs a wait, not panels. If a retry is rate limited again (`429` / `RESOURCE_EXHAUSTED`) the remaining held batches are given up ("quota is gone, not bursting").
5. **`finalize`** writes placeholders (`scene: '[Analysis Failed]'`, `extractionFailed: true`) for what is still failed and returns the failure count.
6. **Failure threshold**: if more than 25% of panels ended as placeholders (`MAX_FAILED_PANEL_SHARE`) the stage **throws**. A failed panel is not a gap, it is a lie handed to the narrator, who invents or repeats the previous panel to fill it, and that is invisible at the end of the run. Pointing the vision slot at a model that cannot take image+schema is the case this catches.

No `retryPolicy` on the graph: `LLMService` already retries, and stacking them multiplies cost. 429s share one cooldown per `LLMService` (`shared/llm/cooldown.ts`) with their own `rateLimitRetries` budget.

Progress: `done/total panels`, plus `retrying N failed batch(es)`.

## Text-only panels

A panel that is only lettering (a lone bubble, a caption card, a title plate) is read by local OCR instead of costing a vision call. The verdict is castId's (`panels.text_only`; for a chapter identified before that column existed, a panel with bubbles and no face is judged here with the same `isTextOnlyPanel` rule). The cleaning worker runs the PP-OCRv5 multilingual detector and the English recognizer (`{read: true}`), lines are merged and ordered bubble by bubble (`joinLines`), and the row becomes a fact: `Off-panel: "…"` when the text sits in a bubble (the speaker is not drawn), `Caption: "…"` otherwise.

It falls back to the vision model whenever OCR is not sure: any line under 0.9 confidence (one- or two-character specks under 0.5 are dropped, not a veto), fewer than two alphanumerics read, or the OCR model missing (after the first failure every later panel goes straight to the vision model). Narration keeps the text as story facts but gives the panel no segment, so it gets no voice and no clip; the chapter canvas labels it "Text only".

## Image encoding

`encodePanelImage(path, panelMaxPx=768, faceTags)`:

- `maxPx` caps **width**, not a square box. Webtoon panels are tall strips; a 791x3692 panel used to reach the model at 110x512, which erased the speech-bubble tail, the only thing that says who is speaking. A height backstop (`MAX_ASPECT = 8`) stops absurdly long strips from exploding into tiles; `withoutEnlargement`.
- **Face tags** (green name box under each named face from `castId`, or `#N` under an unnamed face in an undecided group, so vision can write `#3` as the speaker and the narrator can tag them, see [narration](./narration.md#name-tags-plan-18); ignored groups get no tag) are composited *after* the downscale at normalized coordinates, so labels stay legible. The copy is ephemeral; the panels that reach the video never pass through here. Vision is told to read the tags but never mention them.

## Prompt (`PANEL_VISION_SYSTEM`) highlights

- Text is sorted before anything is written: tailed bubble = speech, tailless bubble/cloud = `(thinking)`, caption box = `Narrator:`, system window = `System:`, drawn SFX = an event not dialogue, signs and titles = setting detail, never a name.
- Speaker ladder: green name tag (a `#N` tag is written as `#N` everywhere, never swapped for a name or a description), then the bubble's **tail** (overrides nearest/largest/centered), then a name spoken aloud in the batch, else `Off-panel:` or a short *distinguishing* label. Bare "a man / unknown / someone" is forbidden (it becomes a character downstream).
- Never describe lettering; report the event it stands for. One clause for stylization (sweatdrop = awkwardness). "This frame, this instant": no invented before/after.
- Skip policy: not-meaningful only for SFX cards, title/credit cards, blank gutters, exact duplicates.
- `skip_reason` is a plain string with `.catch('')`, never `.nullable()`: that becomes `type: ["string","null"]`, which Gemini's API rejects for every batch.
- Schema keys stay snake_case because the prompt names the same fields; rename one without the other and the contract breaks silently. The tail of the prompt ends on the *object* shape on purpose: a list-looking tail primed a bare array from one model.
- Each label sits directly before its image because positional mapping survives Gemini but not most other models (measured: minimax went from every panel wrong to every panel right for +2.5% tokens).

## Config

| Env var | Default | Meaning |
|---|---|---|
| `PANEL_VISION_BATCH_SIZE` | 6 | panels per call |
| `VISION_CONCURRENCY` | 4 | batches in flight |
| `PANEL_MAX_PX` | 768 | width sent to the model |

## UI

Vision has no view of its own in the chapter workspace (`VIEWS` = chunk, castId, narration, tts, video). Its facts show in `PanelCard`/`NarrationView` context, and `characters.groups.list` shows the scene beside face groups. A failed run surfaces as a failed stage with the threshold message.

## Gotchas

- Non-cast-aware: names come only from `castId`'s tags; on a fresh series with no gallery there are none.
- Sarvam is not offered for this slot (text-only chat API).
- Tools: `apps/desktop/tools/checks/visionGraph.check.ts` runs the graph under plain node; keep `graph.ts` free of `~/core/config`.
