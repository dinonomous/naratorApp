# Music

Scores a chapter with background music beds chosen from emotion tags: files the user imports and tags with a mood are measured once, then laid onto the timeline as ordinary audio layers. The pipeline stage exists but is **disabled**; the editor's Score button is the live path. Part of the [pipeline](../pipeline.md) family, next to [video](./video.md).

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/music/musicStage.ts` | `scoreChapter` (the ONE entry point) and `musicStage` (disabled handler). |
| `apps/desktop/main/features/music/musicPlan.ts` | Pure planner: runs, merging, track choice, crop/loop/gain/fade. |
| `apps/desktop/main/features/music/measure.ts` | Pure: parse ffmpeg's report, `computeEnergy`, `bedGain`. |
| `apps/desktop/main/features/music/analysis.ts` | One ffmpeg pass per file, cached in `music_analysis`. |
| `apps/desktop/main/features/music/music.config.ts` | Every tuning number (`MUSIC`, `MUSIC_ANALYZER_VERSION`). |
| `apps/desktop/main/features/music/router.ts` | `music.library | tag | untag | score | clear`. |
| `apps/desktop/main/shared/db/repository/{musicTracks,musicAnalysis,audioLayers}.ts` | `music_tracks`, `music_analysis`, `audio_layers`. |
| `apps/desktop/renderer/hooks/useMusicTracks.ts`, `components/editor/AssetBin.tsx`, `pages/library/editor.tsx` | Tagging and Score/Clear UI. |

## Status

`musicStage` is **not** in `STAGE_ORDER` and its handler is commented out in `apps/desktop/main/pipeline/run.ts`. To re-enable it, put `'music'` back in `STAGE_ORDER` (it belongs after `tts`, because a cue is placed in absolute chapter seconds that only exist once panels are voiced) and re-enable the handler. The renderer labels `music` as a job type only. Today music is applied when the user presses Score in the editor (`music.score`), which calls `scoreChapter` directly.

## Model

- **A file becomes music by being tagged.** `music_tracks` maps an imported audio asset to an emotion (many-to-many: one track may serve two moods, one mood may have several tracks, which the scorer rotates through). Untagged audio is an SFX the user places by hand. The emotion set is narration's `EMOTIONS`, not a second list.
- **Beds are ordinary `audio_layers` rows**, marked by `musicEmotion`. Re-scoring deletes only rows with `musicEmotion` set (`deleteMusicByChapter`) and never touches hand-placed sounds. So every edit the editor makes to a sound applies to a bed and the mix needs no music code.
- **`music_analysis`** is a *measurement*, not a reference: one row per asset, kept out of `assetUsage.ts` and the orphan sweep (otherwise an untagged track would read as in use forever) but `deleteAsset()` clears it first because it holds an FK.

## Analysis (`analysis.ts`, `measure.ts`)

`ensureAnalysis(assetId)` returns the cached row unless `analyzerVersion < MUSIC_ANALYZER_VERSION`. One ffmpeg pass with three pass-through filters (`silencedetect` at -50 dB for 0.2 s, `astats`, `loudnorm=print_format=json`) plus `probeDuration` yields: integrated loudness (LUFS), peak and RMS, entropy, lead-in and tail silence, duration. Failure returns null (an unmeasured track still scores at the fallback gain; losing music is not a reason to fail). Tagging measures immediately (`music.tag`) so scoring later is a DB read.

- `computeEnergy` (0-1, comparable to narration intensity): weighted sum of normalized loudness (-30..-8 LUFS, 0.45), inverted crest factor (18..6 dB, 0.35), entropy (0.5..0.98, 0.2). Any missing input -> null (mood-only matching).
- `bedGain(loudness)`: `10 ** ((targetLufs - loudness)/20)` clamped to 0.02..1, `targetLufs = -30`; unmeasured falls back to 0.18. This is why one hardcoded gain could never work: a bed lands at -30.09 LUFS against a -30 target from a track mastered at -17.15 (the first real track measured -7.5 LUFS and needs 0.075). The -16 LUFS narration level is an assumption; measure a render before trusting it.

## Planning (`planMusic`)

Input: the clip plan (`chapterClipPlan`, read-only; unlike the video stage it synthesizes nothing, so scoring is a click, not an hour of TTS), each clip's emotion and narration intensity, and the tagged library.

1. `toRuns`: consecutive clips sharing an emotion are one run (intensity weighted by screen time).
2. `mergeShortRuns`: a run under `minCueSeconds` (25) is absorbed into its longer neighbour, shortest first (order-independent); the absorber keeps its emotion. Without it a mood-flickering chapter restarts the bed nine times a minute, the most obvious sign of a machine-scored video.
3. `chooseByRules` (the `ChooseTracks` seam a model chooser could replace: it sees every run at once): candidates are tracks tagged with the run's emotion (else `neutral`); cost = |track energy - run intensity| (0.35 if unmeasured) + fit cost (0.1 if it must loop, 0.3 if too short to loop); ties go to the least recently used, so equal tracks rotate.
4. Adjacent runs on the same file merge into one cue (restarting mid-phrase is the seam a listener hears).
5. Per cue: `offset` = the file's lead-in; if the playable span (duration - lead-in - tail) is shorter than the cue, loop it when it is at least `loop.minRegionSeconds` (8) else end the bed early; `gain` from loudness; `fade = min(1.5, length/3)`.

`scoreChapter` then deletes the previous beds and inserts new rows on a track above the user's manual tracks. An empty library returns `tagged: 0` and just clears old beds.

## tRPC (`music.*`)

`library` (tracks with name, url, measured loudness/energy, `bedGain`), `tag({assetId, emotion})` (audio assets only; measures), `untag` (file and analysis stay), `score({chapterId})`, `clear({chapterId})`.

## Gotchas

- Change `MUSIC_ANALYZER_VERSION` when a measurement changes meaning, otherwise stale rows persist forever.
- The mix ignores `track`; it is purely editor presentation.
- `apps/desktop/tools/checks/musicPlan.check.ts`, `musicAnalysis.check.ts`, `audioMix.check.ts` pin this logic.
