# Library and sources

The library feature is the tRPC layer over series, chapters, panels and stored files plus the cascade deletes that keep them consistent; the sources feature pulls chapter images from Webtoons, MangaDex, Asura Scans, or any page via Puppeteer and stores them as bounded ordered strips.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/library/routers/series.ts` | `series.*`: create, list, update, end-credits and thumbnail media, remove (confirmed), `syncChapters`, `story.*`. |
| `apps/desktop/main/features/library/routers/chapters.ts` | `chapters.*`: register, `scrapeAndRegister`, preview, list/get, update, remove. |
| `apps/desktop/main/features/library/routers/panels.ts` | `panels.*`: gallery read model, add, remove, updateBbox, setTrimBbox. |
| `apps/desktop/main/features/library/routers/files.ts` | `files.*`: pick/import, saveAs, paged `library`, reveal, remove. |
| `apps/desktop/main/features/library/chapterMaintenance.ts` | `clearPanelResults`, `clearDownstreamOutputs`, `deleteChapterCascade`. |
| `apps/desktop/main/features/sources/index.ts` | `scrapeChapter`: URL router, download, normalize/store strips, register. Writes a `scrape` job. |
| `apps/desktop/main/features/sources/{factory,registry,types,router}.ts` | Source contracts, the small chapter-image factory, source list and `scrapers.*` router. The factory selects by URL host/UUID, falling back to the generic reader for other URLs; opaque identifiers may use the linked source. |
| `apps/desktop/main/features/sources/webtoons/`, `mangadex/`, `asura/` | Per-source `api.ts` (HTTP/HTML/JSON) and `source.ts` (adapter to `MangaSource`). |
| `apps/desktop/main/features/sources/comizy/` | Chapter-only adapter: validated bootstrap JSON and URL rules. |
| `apps/desktop/main/features/sources/puppeteer/genericScraper.ts` | Headless Chrome fallback for arbitrary reader pages. |
| `apps/desktop/main/features/sources/shared/download.ts` | Concurrent download with retry; `shared/imageHeaders.ts` selects CDN referers by hostname. |
| `apps/desktop/main/shared/media/chapterImagePrepare.ts` | Proportional common-width normalization, bounded lossless strips. |
| `apps/desktop/main/shared/media/chapterImageImport.ts` | Stage managed assets, atomically publish source and invalidate dependent results. |
| `apps/desktop/main/core/config.ts` | `scraperConfig`. |
| `apps/desktop/.puppeteerrc.cjs` | Skips the bundled Chromium download. |

## Library

### Series (`series.*`)

Fields shaping a series: `title`, `genre`, `defaultTone`, `userHints`, `narratorMode`, `narrationPerson`, `narratorVoicePath`, `removeText` (`off` / `empty`: video text removal), `sourceId`, `sourceExternalId`. The voice profile is set through `tts.setSeriesProfile`, not here. Every read is passed through `withUrl` (thumbnail, full-recap video, end-credits URLs via the media server). `list` folds in chapter tallies from one grouped query (`total`, `withVideo`, `complete`) to avoid N+1.

| Procedure | Notes |
|---|---|
| `setEndCredits` / `removeEndCredits` | The single end-credits loop video reused by every range outro. Import path uses `replaceAsset(..., 'import')` so the sweep never reclaims the user's file once detached. |
| `setThumbnail` / `removeThumbnail` | Manual cover; clears `thumbnailFingerprint`. |
| `remove({slug, confirmSlug})` | Cascade: each chapter (`deleteChapterCascade`), chapter ranges and their assets, cast members with reference assets, `deleteStoryState` (not `clearStoryState`, which is an upsert that leaves a live row FK'd into the series), artifacts, jobs, then the series and its own assets. Rows before the assets they reference, always. The slug echo is checked server-side too. |
| `syncChapters(slug)` | Needs `sourceId` + `sourceExternalId`; asks the source for its chapter list and inserts unseen numbers with `sourceUrl`. Images are pulled later. |
| `story.get/put/clear` | Story memory editor. `put` merges onto current state so it does not reset the tier fold cursor. |

### Chapters (`chapters.*`)

`register` optionally normalizes a `rawImagePath` into managed strips through the same importer as scraping. Registration without a path still creates metadata only. `scrapeAndRegister` remains awaited (IPC has no HTTP-style timeout). `preview` returns logical dimensions, revision and bounded JPEG band URLs; `region` returns a token-protected small PNG URL for a global chapter rectangle. `list`/`get`/`getByNumber` add `hasRawImage`, `imageRevision`, `videoUrl`, legacy-only `rawImageUrl`, and latest story `summary`. `update` changes sourceUrl. `remove` cascades, drops the chapter from ranges and deletes emptied ranges, then rebuilds the full recap.

### Panels (`panels.*`)

`listForChapter` joins each panel's latest vision, narration and audio row plus its face boxes, bubbles into the editor/gallery read model, including `framedImageUrl`/`framedWidth`/`framedHeight` (what the video actually frames, the cleaned frame when the series removes text), `keepText`, `removeText`, `textRemoved`, `textOnly` and `appliedPause`. `remove` clears results, deletes the panel, renumbers the rest, decrements `panelCount`. `add` inserts at the reading-order position (`countPanelsAbove(y1)+1`) and shifts later indexes. `updateBbox` drops `panel_faces` (stale boxes and vectors), the bubbles and speaker labels, re-anchors `trimBbox` (shifted by the crop's delta, clamped, dropped if it shrinks under 20 px), and re-runs the frame model on the panel. `setTrimBbox` stores `[x1,y1,x2,y2]` in panel-crop space; `null` clears it ("follow the auto frame"); minimum 20 px. `autoFrame({chapterId})` runs the frame model over every panel without a hand frame. `setKeepText({panelId, keepText})` opts one panel out of text removal. `saveSpeakers` stores a panel's speaker labels (dev builds only; refused when packaged).

### Files (`files.*`)

`pick` (native dialog + import), `pickPath` (dialog without import, for flows that import themselves; using `pick` there double-imports), `import`, `saveAs` (generic native Save As for any asset), `library` (filter by kind/origin/search/unused, **paged in main** because building hundreds of media elements is the cost, returns `totals`), `reveal`, `remove` (refuses with `CONFLICT` while anything references the asset unless `force`). Usage is derived from owning rows by `assetUsage.ts`, the same set the orphan sweep reads. Storage semantics are in [data-and-storage](./data-and-storage.md).

### Maintenance (`chapterMaintenance.ts`)

- `clearPanelResults(panelId)`: vision, panel_faces, audio, scratch wav, narration, in FK order (audio references narration; faces reference panels). Shared by reset/delete and re-chunk.
- `clearDownstreamOutputs(chapterId, stages, options)`: face groups first (a group whose faces are gone is junk that blocks deleting the chapter), the chapter's name tags, each panel's results, chapter artifacts and video asset, status back to `pending`, optional summary/recent-chunk clearing, then a fresh `pending` job per stage. The stage list is a parameter because library must not import `pipeline/`.
- `deleteChapterCascade(chapterId)`: face groups, name tags, panels (results, panel-entity jobs, the row), scenes, summaries, audio layers (and their assets), artifacts, jobs, the chapter row, then its video, raw image and image-strip assets. Order is load-bearing: nothing is deleted while a live row still points at it. `series.remove` reuses it; the recap rebuild is deliberately excluded.

## Sources

### Interface

```ts
interface ChapterSource {
  id; name
  getChapterImageUrls(viewerUrl): string[] // ordered source images for one owned chapter
}
interface MangaSource extends ChapterSource {
  search(query): SourceSearchResult[]      // {externalId, title, coverUrl, publicUrl}
  getSeries(externalId): SourceSeriesDetails
  getChapters(externalId): SourceChapter[] // {externalId, number, title, viewerUrl, uploadDateMillis}
  browseDefault?(): SourceSearchResult[]   // popular list
}
```

`registry.ts` exports `sources = [webtoons, mangadex, asura]`. The `scrapers.*` router exposes `listSources`, `search` and `browse` (both capped at 10), `getSeries`, `getChapters`. Adding a source = an `api.ts` + `source.ts` implementing `getChapterImageUrls`, a registry entry, and (when appropriate) a host/identifier rule in `factory.ts`; `scrapeChapterInner` contains no source-specific branch.

The chapter registry includes those catalog sources plus Comizy, which implements only `ChapterSource`.
This keeps chapter imports independent of catalog browsing without adding unsupported search methods.

| Source | Approach | Notes |
|---|---|---|
| Webtoons (`webtoons/api.ts`) | cheerio over desktop HTML plus `m.webtoons.com/api/v1/webtoon/<titleNo>/episodes` for chapters | Desktop User-Agent is required: a mobile UA redirects to a JS-rendered page none of the selectors match. Images from `div#_imageList > img[data-url]`, falling back to `canvas[data-url]`, then any pstatic image. `externalId` = `titleNo`; chapter number = `episodeNo`. |
| MangaDex (`mangadex/api.ts`) | public REST (`api.mangadex.org`), `at-home/server/<chapterId>` for image URLs | Chapter `viewerUrl` is the chapter UUID, not a URL; a UUID pasted as the URL routes here. |
| Asura Scans (`asura/api.ts`) | public JSON API `api.asurascans.com/api` | No cheerio selectors or Puppeteer needed; slugs keep the site's trailing hash; a locked (early access) chapter throws. |
| Comizy (`comizy/api.ts`, `comizy/source.ts`) | HTML bootstrap JSON, no browser | A chapter-only adapter selected by the factory (not listed in catalog browsing). Manual chapter URLs read the complete ordered `initialChapter.images` list from `__NEXT_DATA__`; the virtualized DOM initially contains only three pages. |
| Generic (`puppeteer/genericScraper.ts`) | headless Chrome | Used only for unknown hosts. Source-specific readers are selected by the factory. |

### Scrape flow (`scrapeChapter`)

1. Create a `scrape` job keyed to the *series* (the chapter row may not exist yet) so Activity shows it ran or failed.
2. The source factory selects by MangaDex UUID or known URL host; other URLs use `scrapeEpisode(url)` (Puppeteer), even in a linked series. Only opaque identifiers fall back to the linked series adapter.
3. **Puppeteer path:** resolve Chrome (`PUPPETEER_EXECUTABLE_PATH`, puppeteer's own, or common system paths; the bundled Chromium download is skipped on purpose, see `.puppeteerrc.cjs`), launch headless with `--no-sandbox`, abort `media` requests, navigate, wait `pageLoadWait`, auto-scroll by `scrollStep` every `scrollDelay` ms to trigger lazy loading, force eager loading from `data-url`/`data-src`/`data-lazy-src`, wait up to `imageLoadWait` for all images, then read `img.src` URLs. The image selector is `#_imageList img` with per-host overrides (`hostImageSelectors`, currently `mgeko.cc`). Zero images throws (selector out of date or the site blocked the request). The browser always closes.
4. `downloadPanels` into `storage/tmp/scrape-<uuid>` with concurrency 3, 15 s timeout, 3 attempts with linear backoff, a Webtoons `Referer` header for `webtoon-phinf.pstatic.net` and a Comizy `Referer` for `*.cmzcdn.org`.
5. `prepareChapterStrips`: common width = `min(800, widest source)`, proportional resize on white, zero-gap source order, lossless PNG parts no taller than 8,000 px. Offsets come from actual encoded heights. No chapter-wide image is assembled.
6. The source factory follows the pasted URL (or MangaDex UUID), so a chapter can be imported from a different site than the series listing. The chosen adapter owns its `getChapterImageUrls` call; `scrapeChapter` has no source-specific branching.
7. Stage generated strip assets before publishing the source. Replacement invalidates old dependent data, resets derived series story memory (its compressed summary/hooks have no chapter provenance), and publishes a fresh source revision in one synchronous transaction; failed preparation/publication preserves the previous chapter and results. Detached generated assets are cleaned after commit. It refuses an active pipeline/job/range render rather than racing its pixels. Always removes the scrape dir; originals are not retained as duplicate managed downloads. Existing chapters are never automatically converted on upgrade.

### UI

Browse (`/browse`, `/browse/series`): pick a source, browse or search, open a series, choose a destination series (existing or new), select chapters and register them (records number + source URL only). Pulling images happens per chapter from the series' Chapters tab or the chapter workspace ("Pull chapter image"), through `chapters.scrapeAndRegister`. See [renderer](./renderer.md).

## Scraper config (`scraperConfig`)

`imageItemsSelector`, `hostImageSelectors`, `viewport` 1280x900, desktop `userAgent`, `pageLoadWait` 3000, `scrollDelay` 80, `scrollStep` 600, `imageLoadWait` 60000, `downloadConcurrency` 3, `downloadTimeout` 15000, `downloadRetries` 3. Constants, not env-backed.

Every scraper GET goes through `sources/shared/http.ts` `httpGet`, which is polite per host and app-wide: at most 4
requests to one host at once (so three chapters pulled together share them), the body read inside that slot (for an
image the body is the transfer), and a 429 or 503 pausing every request to that host for its `Retry-After` (else 1 s,
2 s, 4 s) before up to 3 retries. A `Retry-After` over 60 s is thrown at once rather than slept on.
`tools/checks/sourcesHttp.check.ts` pins all of it against a local server. (Nothing is stitched any more: the downloaded pages go to the strip importer.)

## Gotchas

- Scraping is best-effort and site-shaped: selectors and endpoints break when a site changes; the three API-backed sources are far more stable than the Puppeteer fallback.
- `series.setThumbnail`'s comment still mentions Gemini + Pollinations; the generator is now OpenRouter ([thumbnail](./stages/thumbnail.md)).
- `CLAUDE.md` lists only Webtoons and MangaDex adapters; Asura exists too.
- Explicit re-imports invalidate panels, downstream results, and derived series story memory together with source replacement. Re-detect panels afterwards; app upgrades do not reset existing results.
