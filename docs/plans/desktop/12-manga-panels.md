# 12. Manga panels (future, not planned yet)

> Recorded 2026-10-02 so it isn't lost. Needs its own planning session before any work.
> Related: [11-panel-detector.md](11-panel-detector.md) (webtoon/manhwa/manhua only).


Not part of this plan. Recorded so it isn't lost (user, 2026-10-02):
- **Manga needs its own algorithm.** Its unit is the **page**; pages should be handled separately, not as one long
  stitched image. (Today `features/sources/shared/stitch.ts` stacks all pages into one strip at the widest page's
  width — study whether manga should skip stitching.)
- **Right-to-left reading order** must be studied: panels in rows, rows top→bottom, right→left within a row;
  irregular grids, borderless panels, double-page spreads.
- **Classification manga vs manhwa/webtoon** is needed (per series, maybe auto-detected) to route each to its
  algorithm and reading direction.
- Today's combine (`pickPanels`) is 1-D: side-by-side panels overlap fully in y, so one is deleted — manga needs a
  2-D combine; panel order is by y only (`countPanelsAbove`).
- Library already has chainsaw-man (97 ch), kage-no-jitsuryokusha (95), mushoku-tensei (15) imported, none downloaded.
