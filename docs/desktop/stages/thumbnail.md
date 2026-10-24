# Thumbnail

An on-demand generator that picks the moment a set of chapters should "sell", writes an image prompt from the actual panel art, and paints a 1280x720 thumbnail; used for a series cover and for each chapter range. It is a standalone feature, deliberately **not** in `STAGE_ORDER` (see [pipeline](../pipeline.md)).

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/thumbnail/graph.ts` | The LangGraph (scope -> shortlist loop -> digest -> pickHook -> gatherRefs -> writePrompt -> render -> review ⇄ fix). All I/O injected. Also exports `narrowRange` (scope + the shortlist loop on their own), which the range intro reuses. |
| `apps/desktop/main/features/thumbnail/thumbnail.ts` | Wiring: resolves models, DB loaders, crops, progress bus; `generateThumbnailImage`, `latestChapterIdWithPanels`. |
| `apps/desktop/main/features/thumbnail/prompts.ts` | Pure: `buildDigest`, `HookPickSchema`, `PICK_HOOK_INSTRUCTIONS`, shortlist prompt, `buildImagePromptInstructions`, `ReviewSchema`, `buildReviewPrompt`, `buildImageFixPrompt`, `spread`, `windows`, `panelRef`/`parsePanelRef`. |
| `apps/desktop/main/features/thumbnail/openrouterImage.ts` | `generateImage`: `POST /images` through `remoteCall` (retries, timeout, ledger row), resize to exact size. |
| `apps/desktop/main/features/thumbnail/steps.ts` | Import-free step list, event type, progress key (`range:<id>` / `series:<slug>`). The renderer reads it. |
| `apps/desktop/main/features/thumbnail/router.ts` | `thumbnail.generate`, `thumbnail.events`. |
| `apps/desktop/main/pipeline/routers/chapterRanges.ts` | `chapterRanges.generateThumbnail` (per-range entry point). |
| `apps/desktop/renderer/components/series/videos/ThumbnailProgress.tsx`, `hooks/useThumbnailProgress.ts` | Live progress feed. |
| `apps/desktop/renderer/components/series/settings/CoverAndCreditsCards.tsx`, `videos/ChapterRangesSection.tsx` | Where the buttons live. |

## Entry points

| | Span | Saves |
|---|---|---|
| `thumbnail.generate({seriesSlug, titleText?, userPrompt?})` | the series' latest chapter with panels | replaces `series.thumbnailAssetId`, `artifacts` role `thumbnail`. `userPrompt` is saved to `series.thumbnailPrompt` first. |
| `chapterRanges.generateThumbnail({id, label?, userPrompt?})` | the range's member chapters | replaces `chapter_ranges.thumbnailAssetId` and sets `partLabel`; the range `label` (e.g. "Chapters 13-18") is baked into the image as its headline. |

Every step reads **the caller's chapters only**. The previous version always built from the series' latest chapter, so every range got the same picture with a different badge stamped on it. Model calls are booked to the series via `withUsageScope({seriesSlug, stage: 'thumbnail'})`. Manual upload (`series.setThumbnail`) is the alternative; it clears `thumbnailFingerprint`.

## Graph

```mermaid
flowchart LR
  scope --> R{"more than<br/>detailChapters?"}
  R -- yes --> shortlist --> R
  R -- no --> digest --> pickHook --> gatherRefs --> writePrompt --> render --> review
  review -- blocking issue, rounds left --> fix --> review
  review -- clean or out of rounds --> END[best image]
```

1. **scope:** a range of <= `THUMBNAIL_DETAIL_CHAPTERS` (10) chapters is used as is. A bigger one is narrowed on the chapters' **stored story summaries** (`chapter_summaries`, written by narration; chapters without one are skipped). If none has a summary, an even `spread` of 10 is sampled.
2. **shortlist (loop):** the hook pick reads ~3k tokens of panel lines per chapter; 200 chapters would be a 600k-token request and the tail-position bias gets worse long before that. So windows of `THUMBNAIL_SHORTLIST_WINDOW` (25) summaries (~150 tokens each) are asked, sequentially (a free-tier key hits its rate limit if 9 calls fire together), for their strongest chapters (3 per window; the final round keeps `detailChapters`). Only chapters actually shown are trusted; a window with no usable answer still keeps its middle chapter, and a guard trims if a round fails to shrink, so the loop always ends.
3. **digest:** `buildDigest` of series, cast (20), and per chapter an evenly `spread` sample of `THUMBNAIL_DIGEST_PANELS` (30) panels, each as `chapter:panelIndex narration [seen: ...] [mood: ...] [emotion]`. Taking the first k would give the setup, never the climax. Throws if no narration/vision exists.
4. **pickHook** (`general` slot): `HookPickSchema` = `chapterPeaks[]`, `hook`, `beats[]` (2-3 concrete drawable events staged together; the click comes from collision, not a mood), `panelRefs[]` (`"7:41"`), `title_text`, `reason`. `chapterPeaks` is filled *before* `hook` to beat position bias: on chapters 13-18 the model returned a beat from the tail of an 18k-token digest while a better one sat mid-range; being told not to did not help, forcing a survey did. Panels are addressed as `chapter:panelIndex` because DB ids are not stable across a re-chunk; a bare index is accepted only for single-chapter spans.
5. **gatherRefs:** resolve refs to panels (`THUMBNAIL_REF_PANELS` = 3), crop live, encode. If the pick named nothing resolvable, fall back to the middle panel of the last chapter.
6. **writePrompt** (`vision` slot, since it is handed crops): writes ONE image prompt from the art (no composition templates: ten pretyped styles used to make ranges near-identical). It bakes in the title text rules, an anatomy section, the creator's direction, and hard safety limits last (a direction can shape the picture but never lift them).
7. **render:** `generateImage` on OpenRouter using the `thumbnailImage` slot model; ~1-2 minutes.
8. **review** (`vision` slot, its own instance labelled `thumbnail:review`): sees the prompt (with the creator's direction), the hook, the title and the reference crops next to the image, and returns a 0-10 score and a list of issues (`ReviewSchema`: kind, severity `blocking` / minor, where, fix): a person drawn twice, a wrong face, broken hands, garbled title text. **A review that fails never throws**: the image is already paid for, so it is kept and the failure is noted.
9. **fix** (only on a blocking issue while `THUMBNAIL_FIX_ROUNDS` (2) remain): **edits** the reviewed image rather than painting a new one (`buildImageFixPrompt`, the last image first in the references), then back to review. The run returns the **best-scoring** image (the later one on a tie; an unreviewed image scores below any reviewed one), so a repaint that made things worse is not what the creator gets. `THUMBNAIL_FIX_ROUNDS=0` reviews and reports without repainting.

Each node reports through `reported()` (start/done/failed) and `note()`, which writes `main.log` and streams a `ThumbnailEvent` so the terminal and the UI cannot drift. The renderer subscribes with `thumbnail.events({key})` **before** calling the mutation; both ride the same IPC channel in order, so no early step is missed.

## Image API (`openrouterImage.ts`)

Not `LLMService`: `POST /api/v1/images` through `remoteCall` ([llm-and-settings](../llm-and-settings.md#online-vendors-over-http-sharedremote)) with `{model, prompt, aspect_ratio: '16:9', seed, input_references?}`, response `b64_json` + `usage.cost`. Random seed every press (a slug-derived seed made every regenerate identical). The transport gives it the retries (408/425/429/5xx, honouring `Retry-After`), the 180 s timeout merged with Stop, and one ledger row per image with the billed cost; a 200 that carries an error or no image is treated as the vendor failing. The result is resized with sharp to exactly `1280x720` (`size`/aspect is a request, not a guarantee, and downstream assumes 16:9). References go up as `data:` URLs; the app's asset server is loopback-only so there is no hosted-URL fallback.

## Config (`thumbnailConfig`)

`THUMBNAIL_REF_PANELS` 3, `THUMBNAIL_SEND_REFERENCES` true, `THUMBNAIL_DIGEST_PANELS` 30, `THUMBNAIL_DETAIL_CHAPTERS` 10, `THUMBNAIL_SHORTLIST_WINDOW` 25, `THUMBNAIL_FIX_ROUNDS` 2; `width` 1280 / `height` 720 constants. Models are Settings slots: `general` (shortlist and hook), `vision` (prompt writer and review), `thumbnailImage` (image; OpenRouter only; the catalog needs `?output_modalities=all` because `/models` hides image models). The OpenRouter key is checked up front: every model is resolved before the first paid call so a missing one does not waste the earlier calls. See [llm-and-settings](../llm-and-settings.md).

`sendReferences` is a real trade-off: ON keeps face/wardrobe close to the source but pulls toward the source's own line work; OFF gives unmistakably original artwork with looser identity.

## UI

Series Settings tab `ThumbnailCard` (Generate / upload / remove; prompt direction) and each range card in the Videos tab (`ChapterRangesSection`) with a `ThumbnailProgress` step feed with elapsed timers; `THUMBNAIL_STEPS` typed as a `Record` so a new graph step fails to compile until it has an on-screen name.

## Gotchas

- `prompts.ts` says references are "deliberately NOT sent to the image model", but `THUMBNAIL_SEND_REFERENCES` defaults to **true**, so they are. The prompt instructs style-override either way, which mitigates but does not remove the pull toward the source art (a copyright consideration noted in the code).
- `graph.ts` must stay electron-free (`apps/desktop/tools/checks/thumbnailGraph.check.ts` runs it under plain node). Adding a step is one node and one edge; `THUMBNAIL_STEPS` and the renderer's step labels need it too (`review` and `fix` are hidden in the feed until they start).
- The series cover is generated from only the latest chapter; there is no fingerprint skip, pressing Generate always produces a new image.
