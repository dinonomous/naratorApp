# Library and sources

The library feature is the tRPC layer over series, chapters, panels and stored files plus the cascade deletes that keep them consistent; the sources feature pulls chapter images from Webtoons, MangaDex, Asura Scans, or any page via Puppeteer and stitches them into one tall raw image.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/library/routers/series.ts` | `series.*`: create, list, update, end-credits and thumbnail media, remove (confirmed), `syncChapters`, `story.*`. |
| `apps/desktop/main/features/library/routers/chapters.ts` | `chapters.*`: register, `scrapeAndRegister`, preview, list/get, update, remove. |
| `apps/desktop/main/features/library/routers/panels.ts` | `panels.*`: gallery read model, add, remove, updateBbox, setTrimBbox. |
| `apps/desktop/main/features/library/routers/files.ts` | `files.*`: pick/import, saveAs, paged `library`, reveal, remove. |
| `apps/desktop/main/features/library/chapterMaintenance.ts` | `clearPanelResults`, `clearDownstreamOutputs`, `deleteChapterCascade`. |
| `apps/desktop/main/features/sources/index.ts` | `scrapeChapter`: URL router, download, stitch, register. Writes a `scrape` job. |
| `apps/desktop/main/features/sources/{registry,types,router}.ts` | `MangaSource` interface, the source list, `scrapers.*` router. |
| `apps/desktop/main/features/sources/webtoons/`, `mangadex/`, `asura/` | Per-source `api.ts` (HTTP/HTML/JSON) and `source.ts` (adapter to `MangaSource`). |
| `apps/desktop/main/features/sources/puppeteer/genericScraper.ts` | Headless Chrome fallback for arbitrary reader pages. |
| `apps/desktop/main/features/sources/shared/{download,stitch}.ts` | Concurrent download with retry; sharp stitch. |
| `apps/desktop/main/core/config.ts` | `scraperConfig`. |
| `apps/desktop/.puppeteerrc.cjs` | Skips the bundled Chromium download. |

## Library

### Series (`series.*`)

Fields shaping a series: `title`, `genre`, `defaultTone`, `userHints`, `narratorMode`, `narrationPerson`, `narratorVoicePath`, `sourceId`, `sourceExternalId`. Every read is passed through `withUrl` (thumbnail, full-recap video, end-credits URLs via the media server). `list` folds in chapter tallies from one grouped query (`total`, `withVideo`, `complete`) to avoid N+1.

| Procedure | Notes |
|---|---|
| `setEndCredits` / `removeEndCredits` | The single end-credits loop video reused by every range outro. Import path uses `replaceAsset(..., 'import')` so the sweep never reclaims the user's file once detached. |
| `setThumbnail` / `removeThumbnail` | Manual cover; clears `thumbnailFingerprint`. |
| `remove({slug, confirmSlug})` | Cascade: each chapter (`deleteChapterCascade`), chapter ranges and their assets, cast members with reference assets, `deleteStoryState` (not `clearStoryState`, which is an upsert that leaves a live row FK'd into the series), artifacts, jobs, then the series and its own assets. Rows before the assets they reference, always. The slug echo is checked server-side too. |
| `syncChapters(slug)` | Needs `sourceId` + `sourceExternalId`; asks the source for its chapter list and inserts unseen numbers with `sourceUrl`. Images are pulled later. |
| `story.get/put/clear` | Story memory editor. `put` merges onto current state so it does not reset the tier fold cursor. |

### Chapters (`chapters.*`)

`register` (optionally with a `rawImagePath`, imported as an asset), `scrapeAndRegister` (awaited mutation, no progress events, documented v1 simplification: IPC has no HTTP-style timeout), `preview` (downscaled JPEG url plus the raw image's **true** size; bboxes stay in raw coordinates and the canvas maps against that size), `list`/`get`/`getByNumber` (adds `videoUrl`, `rawImageUrl`, latest story `summary`), `update` (sourceUrl), `remove` (cascade, also drops chapters from ranges and deletes ranges that become empty, then `rebuildFullRecap`).

### Panels (`panels.*`)

`listForChapter` joins each panel's latest vision, narration and audio row plus its face boxes into the editor/gallery read model, including `framedImageUrl`/`framedWidth`/`framedHeight` (what the video actually frames) and `appliedPause`. `remove` clears results, deletes the panel, renumbers the rest, decrements `panelCount`. `add` inserts at the reading-order position (`countPanelsAbove(y1)+1`) and shifts later indexes. `updateBbox` drops `panel_faces` (stale boxes and vectors) and re-anchors `trimBbox` (shifted by the crop's delta, clamped, dropped if it shrinks under 20 px). `setTrimBbox` stores `[x1,y1,x2,y2]` in panel-crop space; `null` clears it; minimum 20 px.

### Files (`files.*`)

`pick` (native dialog + import), `pickPath` (dialog without import, for flows that import themselves; using `pick` there double-imports), `import`, `saveAs` (generic native Save As for any asset), `library` (filter by kind/origin/search/unused, **paged in main** because building hundreds of media elements is the cost, returns `totals`), `reveal`, `remove` (refuses with `CONFLICT` while anything references the asset unless `force`). Usage is derived from owning rows by `assetUsage.ts`, the same set the orphan sweep reads. Storage semantics are in [data-and-storage](./data-and-storage.md).

### Maintenance (`chapterMaintenance.ts`)

- `clearPanelResults(panelId)`: vision, panel_faces, audio, scratch wav, narration, in FK order (audio references narration; faces reference panels). Shared by reset/delete and re-chunk.
- `clearDownstreamOutputs(chapterId, stages, options)`: face groups first (a group whose faces are gone is junk that blocks deleting the chapter), each panel's results, chapter artifacts and video asset, status back to `pending`, optional summary/recent-chunk clearing, then a fresh `pending` job per stage. The stage list is a parameter because library must not import `pipeline/`.
- `deleteChapterCascade(chapterId)`: face groups, panels (results, panel-entity jobs, the row), scenes, summaries, audio layers (and their assets), artifacts, jobs, the chapter row, then its video and raw image assets. Order is load-bearing: nothing is deleted while a live row still points at it. `series.remove` reuses it; the recap rebuild is deliberately excluded.

## Sources

### Interface

```ts
interface MangaSource {
  id; name
  search(query): SourceSearchResult[]      // {externalId, title, coverUrl, publicUrl}
  getSeries(externalId): SourceSeriesDetails
  getChapters(externalId): SourceChapter[] // {externalId, number, title, viewerUrl, uploadDateMillis}
  browseDefault?(): SourceSearchResult[]   // popular list
}
```

`registry.ts` exports `sources = [webtoons, mangadex, asura]`. The `scrapers.*` router exposes `listSources`, `search` and `browse` (both capped at 10), `getSeries`, `getChapters`. Adding a source = an `api.ts` + `source.ts` and a registry entry, plus a branch in `scrapeChapterInner` for its image URLs.

| Source | Approach | Notes |
|---|---|---|
| Webtoons (`webtoons/api.ts`) | cheerio over desktop HTML plus `m.webtoons.com/api/v1/webtoon/<titleNo>/episodes` for chapters | Desktop User-Agent is required: a mobile UA redirects to a JS-rendered page none of the selectors match. Images from `div#_imageList > img[data-url]`, falling back to `canvas[data-url]`, then any pstatic image. `externalId` = `titleNo`; chapter number = `episodeNo`. |
| MangaDex (`mangadex/api.ts`) | public REST (`api.mangadex.org`), `at-home/server/<chapterId>` for image URLs | Chapter `viewerUrl` is the chapter UUID, not a URL; a UUID pasted as the URL routes here. |
| Asura Scans (`asura/api.ts`) | public JSON API `api.asurascans.com/api` | No cheerio selectors or Puppeteer needed; slugs keep the site's trailing hash; a locked (early access) chapter throws. |
| Generic (`puppeteer/genericScraper.ts`) | headless Chrome | Used for any other host. |

### Scrape flow (`scrapeChapter`)

1. Create a `scrape` job keyed to the *series* (the chapter row may not exist yet) so Activity shows it ran or failed.
2. Route by input: MangaDex UUID; `webtoons.com`; `asurascans.com`/`asuracomic.net`; else `scrapeEpisode(url)` (Puppeteer).
3. **Puppeteer path:** resolve Chrome (`PUPPETEER_EXECUTABLE_PATH`, puppeteer's own, or common system paths; the bundled Chromium download is skipped on purpose, see `.puppeteerrc.cjs`), launch headless with `--no-sandbox`, abort `media` requests, navigate, wait `pageLoadWait`, auto-scroll by `scrollStep` every `scrollDelay` ms to trigger lazy loading, force eager loading from `data-url`/`data-src`/`data-lazy-src`, wait up to `imageLoadWait` for all images, then read `img.src` URLs. The image selector is `#_imageList img` with per-host overrides (`hostImageSelectors`, currently `mgeko.cc`). Zero images throws (selector out of date or the site blocked the request). The browser always closes.
4. `downloadPanels` into `storage/tmp/scrape-<uuid>` with concurrency 3, 15 s timeout, 3 attempts with linear backoff, a Webtoons `Referer` header for `webtoon-phinf.pstatic.net`.
5. `stitchPanels`: canvas width = the widest image, every image resized to that width, stacked with `panelGap` (0) on white, PNG.
6. Existing chapter number: `replaceAsset(old raw image, stitched, cb)` (no orphan) and update `sourceUrl`; new: `importFile(stitched, 'generated')` then `insertChapter`. Always removes the scrape dir.

### UI

Browse (`/browse`, `/browse/series`): pick a source, browse or search, open a series, choose a destination series (existing or new), select chapters and register them (records number + source URL only). Pulling images happens per chapter from the series' Chapters tab or the chapter workspace ("Pull chapter image"), through `chapters.scrapeAndRegister`. See [renderer](./renderer.md).

## Scraper config (`scraperConfig`)

`imageItemsSelector`, `hostImageSelectors`, `viewport` 1280x900, desktop `userAgent`, `pageLoadWait` 3000, `scrollDelay` 80, `scrollStep` 600, `imageLoadWait` 60000, `downloadConcurrency` 3, `downloadTimeout` 15000, `downloadRetries` 3, `stitchBackground` white, `panelGap` 0. Constants, not env-backed.

## Gotchas

- Scraping is best-effort and site-shaped: selectors and endpoints break when a site changes; the three API-backed sources are far more stable than the Puppeteer fallback.
- `series.setThumbnail`'s comment still mentions Gemini + Pollinations; the generator is now OpenRouter ([thumbnail](./stages/thumbnail.md)).
- `CLAUDE.md` lists only Webtoons and MangaDex adapters; Asura exists too.
- Re-scraping a chapter replaces its raw image but leaves panels and results pointing at old geometry; re-chunk afterwards.
