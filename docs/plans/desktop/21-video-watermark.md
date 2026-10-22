# 21 — Video watermark (one app-wide setting, burned into every video)

**Status:** stages 1–3 built 2026-10-17, uncommitted. `pnpm typecheck`, `lint`, `check` (incl. `watermark.check.ts`) green;
the packaged smoke's `watermarkFont` check passes. Verified: Settings card over CDP (light + dark), the real
`prepareWatermark` + `renderPanelClip` in a harness (text and logo; the mark is present on the fade-in frame; no added
render time), the Videos-tab notice. Not yet done: a real chapter re-render in the app. The three decisions at the end
still use the recommended answers.

**Where the build differs from the design below:**
- Storage and rasterizing share one file, `features/video/watermarkRender.ts`. There is no separate `watermarkSettings.ts`.
- The out-of-date warning is computed in the renderer: the Videos tab compares `chapters.video_watermark` with
  `video.watermark.get().key`. `chapterRanges.render` is unchanged.
- The logo is imported through `video.watermark.importImage`, which refuses files that sharp can't read as an image.
- The font is `resources/fonts/Figtree-Bold.ttf`: a static instance of the fontsource variable woff2 the UI already ships,
  made with fontTools `varLib.instancer` (wght=700). Pango only renders the default Light instance of the variable file.
  Ceiling: the file is the **Latin subset only**, so other scripts fall back to whatever font the OS has.

## What the user asked for

- A watermark on the finished videos.
- It can be an **image** (a logo) or **text**, with basic controls: translucency and placement.
- It is set **once, in Settings**, not per series, and applies to every video from every series.
- Research where YouTubers and broadcasters put watermarks, so the mark protects the video without
  spoiling it for viewers.

## Research: where a watermark goes and how loud it is

| Source | What it says | What we take from it |
|---|---|---|
| YouTube's own "video watermark" ([Help](https://support.google.com/youtube/answer/10456525)) | Square image, min 150×150, under 1 MB. YouTube draws it **bottom-right**. Display time: last 15 s, from a custom start, or the entire video. Landscape only. | Bottom-right is YouTube's spot. A creator who also turns on YouTube's subscribe watermark gets two marks in one corner. |
| YouTube cards ([guide](https://nealschaffer.com/youtube-cards/)) | The card teaser ("i") shows in the **top-right** when a card fires. End screens fill the last 5–20 s; teasers are suppressed then. | Top-right is shared only briefly, and only on videos that use cards. |
| YouTube captions ([W3C a11y list](https://lists.w3.org/Archives/Public/public-html-a11y/2014Dec/0035.html)) | Captions default to **bottom-centre**. Player controls also draw over the bottom strip on hover or pause. | Never bottom-centre. We ship an SRT with every chapter, so captions are always in play. |
| Broadcast "bugs" ([Wikipedia](https://en.wikipedia.org/wiki/Digital_on-screen_graphics_by_country)) | A corner: bottom-right in the US/Canada, top-left in the UK, top-left in China. Usually grey or white at low opacity. Bright static logos cause burn-in on some screens ([DOG article](https://en.wikipedia.org/wiki/Digital_on-screen_graphic)). | A small, translucent, single-colour mark in a corner is the long-standing norm. It should not be 100% opaque white. |
| EBU R95 safe areas ([EBU](https://tech.ebu.ch/publications/r095)) | Graphics-safe area: **5%** in from each edge (3.5% for action). The broadcast bug sits at the corner of that area. | Default margin is 5% of each dimension: 96 px from the side and 54 px from the top at 1080p. |
| Watermark guides ([Zight](https://zight.com/blog/best-practices-for-video-watermark-design/), [Movavi](https://www.movavi.com/support/how-to/how-to-add-watermark-to-video/)) | 50–70% opacity, small, the same place on every video. Bottom-right is the common default; top-right when the bottom has content. | Default opacity 60%, one fixed position across all videos. |
| Anti-piracy marks ([VdoCipher](https://www.vdocipher.com/glossary/dynamic-watermarking/), [Gumlet](https://www.gumlet.com/learn/dynamic-watermark-vs-forensic-watermark/)) | A fixed corner mark can be cropped or blurred out. "Dynamic" marks move periodically so they can't be, but they are built for per-viewer forensic marks on paid streams. | A corner mark deters casual re-uploads and brands clips shared elsewhere. It does not stop a determined thief. The real defence on YouTube is the Copyright Match tool and takedowns that block re-uploads ([YouTube blog](https://blog.youtube/news-and-events/helping-creators-protect-their-content)). Moving the mark is deferred (see Stage 4). |

YouTube also publishes ad safe zones ([PDF](https://services.google.com/fh/files/misc/universalsafezones-youtube.pdf)).
These apply to video **ads**, which carry skip buttons and CTAs in the corners. They don't apply to an ordinary upload.

### Measured here: does a corner mark cover the art?

Our frame is a vertical panel centred on a blurred copy of itself (`kenBurnsGeometry.ts`). The corners are usually
blur, not art. I replayed the geometry, including the 1.07 maximum zoom and the 60 px pan, on the 3,938 narrated panels
in a copy of the dev DB (10 series). The panel's right edge sits at a median of 1,412 px out of 1,920.

| Mark (top or bottom right, 5% margin) | Clips where the art reaches under it |
|---|---|
| Square logo, 7% of frame height (76 px) | **6.5%** |
| Text, about 300 px wide | 18.6% |

It depends on the series. The Mafia Nanny is 4.5% for the logo, but True Beauty draws wide panels and reaches 68%.
So the mark stays translucent by default and never moves out of the way of the art. Viewers expect one fixed place, and
a translucent mark over art for a few clips is the normal trade.

### Defaults this gives

| Setting | Default | Range | Why |
|---|---|---|---|
| Position | **top-right** | 3×3 grid | Clear of YouTube's bottom-right watermark, the captions, the progress bar and hover controls. The card teaser is the only overlap, and only for a moment. |
| Size (mark height, % of frame height) | 7% image, 4% text | 2–20% | Broadcast-bug scale. Width is capped at 35% of the frame so long text can't sprawl. |
| Opacity | 60% | 10–100% | Middle of the 50–70% guidance. Avoids burn-in. |
| Margin | 5% | 0–10% | EBU graphics-safe. |
| Text style | white, Figtree Bold, soft dark shadow | colour picker | Readable over both a dark blur and white art. |
| When | the whole video | — | Only the whole video protects a clipped excerpt. YouTube's "last 15 s" option is for its subscribe button, not theft. |

The UI warns at the position: bottom-centre collides with captions, centre covers the art, and bottom-right is
YouTube's own watermark spot.

## How video output works today (where a mark has to go in)

| Output | Made by | How |
|---|---|---|
| Panel clip | `renderPanelClip` (`features/video/videoRender.ts`), called **only** from `video.ts` | one ffmpeg per clip: scale + overlay + `fade`, re-encoded with libx264 |
| Chapter video | `renderChapterVideo` (`video.ts`) | concat of the clips (`-c copy`), then audio layers (`-c:v copy`) |
| Full recap | `rebuildFullRecap` (`video.ts`) | concat of chapter videos, **video stream-copied** |
| Range video | `chapterRanges.render` (`pipeline/routers/chapterRanges.ts`) | concat of chapter videos (stream-copied) + an optional end-credits clip (`renderEndCredits`) |

Every picture that reaches a viewer is first encoded in `renderPanelClip`. Every later step copies the video stream.
**So the mark is burned in per clip.** It costs no extra encode: the clip is encoded anyway, and adding one static overlay
is small next to the per-frame `scale=eval=frame` that dominates the clip time. Recaps and ranges inherit the mark through
their stream copies. A separate final pass would re-encode every chapter, and every range (hours of 1080p), for nothing.

The trade-off: changing the mark does not update videos already rendered. Stage 2 records which mark each chapter video
carries, so the UI can say which ones are out of date.

**System ffmpeg is not guaranteed to have `drawtext`** (`shared/media/ffmpeg.ts` uses whatever ffmpeg is on the
machine). So text is never drawn by ffmpeg. sharp turns both kinds (image or text) into one RGBA PNG, and ffmpeg only
does `overlay`, which is a core filter in every build. I checked locally that sharp 0.35 renders text from a `fontfile`.

## Design

### 1. One `WatermarkSettings` type — `features/video/watermark.ts` (import-free)

The renderer value-imports this file for the preview, like `slots.ts` and `voiceProfile.ts`. Contents:

```ts
type WatermarkPosition = 'top-left' | 'top-center' | 'top-right' | 'middle-left' | 'center' | 'middle-right'
  | 'bottom-left' | 'bottom-center' | 'bottom-right'

interface WatermarkSettings {
  enabled: boolean
  kind: 'image' | 'text'
  imageAssetId: string | null
  text: string            // ≤ 40 chars
  textColor: string       // #rrggbb
  position: WatermarkPosition
  size: number            // mark height, % of frame height
  opacity: number         // 0.1..1
  margin: number          // % of each frame dimension
}
```

- `DEFAULT_WATERMARK` is disabled, top-right, 7%, 0.6, 5%, white.
- `normalizeWatermark(x)` clamps every field and fixes a bad enum. Every read goes through it.
- `watermarkProblem(s)` returns a reason or null: "enabled, image, no image", or "enabled, text, empty text". Save
  waits for null, and so does the render.
- `markBox(s, naturalW, naturalH)` returns `{ x, y, w, h }` in 1920×1080 output pixels. The height comes from `size`, the
  width from the aspect ratio, capped at 35% of the frame width. The position comes from the anchor and the margin. x and
  y are rounded to even numbers, because yuv420 chroma is 2×2. **The export and the Settings preview both call this one
  function.**
- `watermarkKey(s)` is a short stable string of the normalized settings. It is `''` when disabled. Stage 2 stores it
  per video.

### 2. Storage — `features/video/watermarkSettings.ts`

This copies `tts/voiceSettings.ts`: one `app_settings` row, `video.watermark`, holding JSON. `appWatermark()` and
`setAppWatermark()` both go through `normalizeWatermark`. There is no series level: the user wants one setting for every
series.

The logo is an ordinary **imported** asset (`files.pick` + `files.import`, `origin: 'import'`), so the sweep never
deletes it. `repository/assetUsage.ts` gets an `AssetRole` `'watermark'` (label "Video watermark"), read from the
settings row. The same id goes into `sweepOrphanedAssets()`, keeping the rule that the two read the same set;
`tools/checks/db.check.ts` pins that. With this, the Assets page shows the logo as in use.

### 3. Rasterize once per render — `features/video/watermarkImage.ts` (sharp)

`prepareWatermark(settings): Promise<{ path, x, y } | null>`

- It returns null when the mark is disabled.
- If `watermarkProblem` is set, or the logo's file is gone, it **throws** a message that names the Settings row. It runs
  before the first clip, so it fails in milliseconds and doesn't throw away a render. A silent unwatermarked video is the
  worse failure, because the user asked for every video to carry the mark.
- **Image:** resize to `markBox` w×h (`fit: inside`), `ensureAlpha`, multiply the alpha by `opacity`, write a PNG to
  `tmpFile('.png')`.
- **Text:** `sharp({ text: { text: markup, fontfile, rgba: true, dpi: 72 } })` with Pango markup. **The user's text is
  XML-escaped** (`& < > " '`) before it goes into the markup. Then trim, resize to height h, and composite a blurred black
  copy offset by 2 px underneath for the shadow. Apply opacity the same way.
- **Font:** bundle `resources/fonts/Figtree-Bold.ttf` (OFL 1.1; ship its `OFL.txt` too). Fontsource only ships
  woff/woff2, and Pango can't be relied on to read woff2. Add an `extraResources` entry. Resolve the path like
  `ml/onnx.ts` does (`app.isPackaged ? resourcesPath : appPath/resources`). The UI uses the same family, so the preview
  matches.

Both `renderChapterVideo` and any later caller compute the mark once per chapter render and delete the file in their
`finally`.

### 4. Burn it in — `renderPanelClip`

`PanelClipSpec` gets `watermark?: { path: string; x: number; y: number }`. When it is set:

```
-loop 1 -t <duration> -i <mark.png>          # input 3; audio stays input 2, so `-map 2:a` is unchanged
... [0:v][fgscaled]overlay=…,fade=…[base];[base][3:v]overlay=x=X:y=Y[outv]
```

The mark is overlaid **after** the `fade-from-black`. That keeps it steady through every cut, like a broadcast bug, and
it doesn't blink at each clip. With no watermark, the filter string is byte-identical to today's.

`renderEndCredits` gets **no** mark (decision 1). The end-credits loop is the creator's own branded outro, and YouTube's
end-screen elements are placed over those last 5–20 s.

### 5. Out-of-date videos

- New column `chapters.video_watermark` (text, null). The video stage writes `watermarkKey(current)` next to
  `videoAssetId`. `pnpm db:generate` creates the migration.
- Videos tab and chapter video view: a chip "Older watermark" when the stored key differs from the current one. Its
  tooltip says "Re-render this chapter's video to update it". Re-rendering is the existing run with `fromStage: 'video'`.
  It is local and free (ffmpeg, plus Kokoro if a wav is missing).
- `chapterRanges.render` logs and returns the list of member chapters with a stale key. The UI shows it as a warning
  toast. It does not block: the user decides.

### 6. Settings UI — `renderer/components/settings/WatermarkCard.tsx`

A new `Section title="Watermark"` on `pages/settings.tsx`, after Narrator voice. The description reads "Burned into
every chapter, recap and range video."

Controls:
- an on/off `Switch`;
- an Image | Text `Segmented`;
- for **Image**: a picker (thumbnail, file name, Replace, Remove), with the hint "PNG with transparency works best";
- for **Text**: an input (40 chars) and a colour swatch;
- a **3×3 position grid** with the recommended cell marked, and a one-line warning under the risky cells;
- sliders for size, opacity and margin, each showing its value ("60%");
- Save and Revert (VoiceCard's dirty/save pattern, using `watermarkProblem` as the gate).

A **live 16:9 preview** sits beside the controls. Its inner box is 1920×1080, `transform: scale()`d to fit. It shows a
real panel from the library (`video.watermarkPreview`, the newest narrated panel's `/panel/<id>` URL; screentone when
the library is empty), drawn the way the export draws it: a blurred, darkened cover plus the panel centred at 92%
height. The mark is placed with `markBox()`, so the preview and the export share the math. A faint dashed EBU 5%
safe-area outline appears while you drag a slider.

Router (`features/video/router.ts`, zod on every input): `video.watermark` (get), `video.setWatermark`,
`video.watermarkPreview`.

### 7. Checks

- `tools/checks/watermark.check.ts`: `normalizeWatermark` clamps, `markBox` for all 9 positions (inside the frame,
  margins honoured, even x/y, width cap), `watermarkKey` (stable; `''` when disabled; changes when any field changes),
  and the escaping that `watermarkImage` uses (as a pure helper exported from `watermark.ts`).
- `core/smoke.ts`: one more check that renders a text mark with the **bundled** font. This proves Pango and the font
  load in the packaged app on macOS and Windows, which is the real risk in this plan.

## Stages (delegate-stage workflow)

| # | Stage | Size | Paid calls |
|---|---|---|---|
| 1 | `watermark.ts`, `watermarkSettings.ts`, router get/set/preview, assetUsage + sweep role, `watermark.check.ts` | S | none |
| 2 | Font in `resources/`, `watermarkImage.ts`, overlay in `renderPanelClip`, wired into `renderChapterVideo`, `chapters.video_watermark` + migration, stale list from range render, smoke check | M | none |
| 3 | `WatermarkCard` + preview + stale chips in the Videos tab and chapter view | M | none |
| 4 | Deferred, not planned: the mark in the editor's program monitor (`previewCompositor`; extend `scene.check.ts`); logo **and** text side by side; "start after N seconds"; corner-hop (move the mark every few minutes to resist cropping) | — | — |

**Verify, stage 2:** render one chapter whose wavs exist and whose series voice is Kokoro, so it stays free. Then:

- `ffmpeg -ss 5 -frames:v 1` on the output, and check that the corner pixels differ from a render with the mark off;
- confirm the mark is present on the first frame of a clip, during the fade;
- time a clip with and without the mark: the overlay should add under 5%;
- confirm a range render of that chapter still takes the stream-copy path (log line).

**Verify, stage 3:** follow the UI-taste rule: screenshots in dark and light, a ponytail self-review, icons on the
controls.

## Open decisions (the plan uses the first answer)

1. **End-credits segment of a range video:** no mark (recommended: it is your branded outro, and YouTube end screens sit
   there), or the mark too?
2. **Image or text, or both together?** v1 is one or the other. Logo + @handle side by side is Stage 4.
3. **Default corner:** top-right (recommended: clear of YouTube's watermark, captions and controls), or bottom-right
   (the US broadcast habit)? It is a default only; the grid lets you pick any spot.
