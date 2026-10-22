# Chapter image regions

Chapters imported after this change are ordered lossless strips, at most 800 px wide and 8,000 px high. A chapter is one logical image; storage boundaries are never story-panel boundaries. Existing single-image chapters and their coordinates remain valid.

## Stages

| Stage | Scope | Done when |
|---|---|---|
| 1 | Electron-free region reader, strip preparation, schema and source adapters | Pixel/seam/budget/legacy checks pass; additive migration generated |
| 2 | Pipeline crops, enrollment, caches, lifecycle | Typecheck and checks pass for migrated main consumers |
| 3 | Editor bands, region HTTP endpoint, image availability | Renderer typecheck/lint; band and coordinate interactions verified |
| 4 | Imports, evaluation and training readers | No maintained reader assumes one raw file; failed chapter runs locally without a giant stitch |
| 5 | Review and acceptance | Desktop checks, typecheck, lint, packaged smoke; limitations recorded honestly |

## Consumer inventory

| Consumer | Coordinate space | Shared access |
|---|---|---|
| Scraper/manual chapter registration | Source order, common normalized width | Prepare strips and atomically publish source |
| Chunking | Chapter-global windows: 4,000 high / 2,000 stride | Region reader, unchanged YOLOX preprocessing |
| Cast ID/vector export | Chapter-global panel bbox; panel-local face boxes | Lightweight openChapter, asynchronous crop |
| Character enrollment/face assignment/group naming | Chapter-global face bbox | Region crop, then existing 512-square reference resize |
| Vision/thumbnail panel references | Chapter-global full-panel bbox | Existing PNG scratch-file interface |
| Cleaning/video | Panel-local bubbles and trim | Full panel first for cleaning; effective trim afterwards |
| Gallery/monitor | Full or framed panel bbox | JPEG cache and URL keyed by source revision |
| Chapter editor | Chapter-global bboxes and pointer coordinates | Visible preview bands, logical geometry container |
| Editor face popup | Chapter-global face bbox | Bounded HTTP region image |
| Readiness queries/UI | Source availability | Explicit hasRawImage; rawImageUrl is legacy-only |
| Asset usage/sweep/delete | All persisted strip asset references | Matching reference enumeration and detach-before-delete |
| TS evaluations and Python dataset/parity tools | Chapter-global boxes from a COPY of DB | Same source metadata and region semantics |

Standalone covers, generated thumbnails, cast reference assets, audio, and video remain ordinary assets. Narration, TTS, and music need no image-reader changes.

## Invariants and defaults

- New common width is min(800, maximum source width); no chapter-wide output image is made. Source order and zero gaps are preserved. Stored metadata comes from actual encoded strips.
- Strips are bounded at 8,000 rows, RGB and lossless. Resizing a source uses one consistent interpolation mapping before slicing, so a slice boundary does not introduce a resampling seam.
- readRegion clamps a rectangle to chapter pixels before calculating its output budget, returns null for an empty result, and treats missing/corrupt source parts as errors rather than blank patches. The HTTP region route follows that same clamp-first contract.
- The process-wide decoded cache is bounded to 64 MiB; concurrent crop assemblies are limited to two. A *clamped* RGB output above 64 MiB fails before allocation. These are image-reader budgets, not a promise about total RSS or codec memory.
- Panel, face, bubble, and trim coordinates retain their current conventions. Model input sizes and algorithms do not change.
- Source revisions participate in derived filenames and immutable media URLs. Re-imports replace the source only after preparing every part, invalidate downstream results, and reset derived series story memory because its compressed summary and hooks have no per-chapter provenance. Upgrade alone changes no existing pixels/results.
- New strips are managed generated assets, including normalized manual chapter imports. Original user-selected files outside storage are never deleted.
- Legacy sources are read through bounded derived bands, preserving their original width and global coordinates.
- Preview images are bounded bands at up to 600 px wide. The editor never falls back to downloading one enormous image.
- Explicit source metadata drives development readers; live DBs are never used for evaluation mutations. No training or paid model calls are part of acceptance.

## Progress

Implementation is complete. Stage 1 independently verified: desktop check scripts,
main/renderer typecheck, and renderer lint pass. Reader tests compare exact RGB pixels
across seams and edge clamps, verify proportional resize and legacy transparency,
exercise cancellation/cache budgets, and roll back failed source publication.
Migration 0036 is additive; existing chapter pixels and results are not converted.

Publication and dependent-result invalidation share one outer transaction in the
import stage; detached asset cleanup happens only after that commit. Review also
confirmed that both the reader and the HTTP endpoint enforce the output limit only
after clamping, and that a replacement resets derived story memory rather than
silently retaining obsolete plot facts.

Python dataset/parity readers now share the same ordered offsets and bounded region
contract; their synthetic legacy/segmented pixel check passes. No training has run.

Stage 2 independently verified: check scripts, typecheck and lint pass. Review
identified and fixed a queued crop/source-replacement cache race and moved
detection ahead of deletion. The new race regression fails with the previous
ordering and passes with captured source metadata and matching pixels.
Cleaning checks the source revision before publishing derived outputs.
Stage 3 independently verified: all 52 check scripts, typecheck and lint pass.
Preview bands and region crops preserve seam pixels; tests cover proportional
previews, source replacement, queued preview races, cancellation and oversized
requests. Review made band retry controls sticky and raised them above bbox
overlays, so errors remain visible and clickable. Real HTTP and renderer
interaction verification is reserved for the packaged smoke pass.

Stage 4 now stages normalized generated strips before publication, uses a
single immediate SQLite transaction to publish a new revision and invalidate
geometry-dependent rows, and cleans detached generated assets only after a
successful commit. A re-import refuses live DB jobs, rendering ranges and an
in-memory active pipeline run. The import check covers failed preparation,
cancellation, active-job refusal, replacement invalidation, orphan cleanup and
source reopening. The source selector is a small factory: each catalog adapter
owns its image-url lookup, while one import-time chooser selects a linked
source, known URL host/UUID, or the generic browser reader. No class hierarchy
or dependency was introduced.

Stage 5 verified desktop typecheck, all check scripts, renderer lint, the
offline evaluation TypeScript build, the Python chapter-reader check, and the
unpacked packaged-app smoke test. The smoke test seeds both an 800 px segmented
chapter and a 1,200 px legacy chapter; it verifies preview/region HTTP status
handling, exact storage-seam pixels, cleaned monitor output, drawing panel
boxes across preview seams in both coordinate systems, and four face-region
popups spanning preview and storage seams. Smoke mode alone bypasses account
sign-in so this isolated, no-network check can reach the renderer; normal
packaged builds still require sign-in.

## Local long-chapter benchmark

`tools/evals/chapter-regions-bench.ts` ran against the retained 19 original
downloads for Raising Villains the Right Way chapter 1, in throwaway storage.
It used CPU-only local panel inference, not a paid model or the user's live DB.

| Measurement | Observed |
|---|---|
| Logical chapter | 800 × 231,274 px |
| Stored strips | 36 |
| Preparation | 10,185 ms |
| Cross-strip crop, cold / warm | 52 / 5 ms |
| Detector windows / resulting panels | 115 / 101 |
| Detection plus sample crops | 12,462 ms |
| Process peak RSS | 629 MiB |
| Retained decoded cache at finish | 54,861,600 bytes |

Every stored seam matched a small physically joined reference crop exactly.
No chapter-sized image was assembled. RSS includes native codecs, ONNX and
allocator retention; the 64 MiB cache limit is **not** a total-RSS limit.
These timings describe this machine and chapter, not a general performance promise.

A repeat run measured 9,890 ms preparation, 50 / 5 ms cold / warm crop, and
11,588 ms detection plus samples. RSS after preparation was 298 MiB, after
model opening 514 MiB, and peak 630 MiB. This distinguishes native/model
memory from the bounded decoded-strip cache rather than implying total memory
is capped at 64 MiB.
