# The homepage

How `/` is built: the section components in `components/home/`, the data file that drives them, the media in `public/home/`, and where those assets came from.

## Key files

| Path | Role |
|---|---|
| `apps/web/app/page.tsx` | Composes the sections; exports SEO/Open Graph metadata |
| `apps/web/components/home/data.ts` | All homepage copy that is data: hero clip cues, strip boxes, narrators, stats, steps, cast, story memory, recaps, comparison table, FAQ |
| `apps/web/components/home/home.module.css` | The homepage CSS module (about 1,240 lines) |
| `apps/web/components/home/media.tsx` | Client media helpers: `LoopVideo`, `CaptionedPlayer` |
| `apps/web/components/home/HeroStage.tsx` | Client: raw strip synced with the hero video |
| `apps/web/components/home/NarratorTabs.tsx` | Client: accessible vertical tabs, one clip per narrator |
| `apps/web/public/home/` | About 8 MB of real app output: mp4 clips, jpg posters, webp screenshots and thumbnails |
| `apps/web/e2e/home.spec.ts` | Homepage tests |
| `docs/HOMEPAGE.md` | Research, design, copy decisions and build history |

For why the page says what it says (positioning, pricing research, the beta funnel), read [../HOMEPAGE.md](../HOMEPAGE.md); this doc only describes the implementation.

## Sections, in order

| Component | Anchor | Content | Client? |
|---|---|---|---|
| `Nav` | | Brand, anchor links, Sign in, "Join the beta" (`/beta`) | no |
| `Hero` | `#top` | Badge, h1 "Chapter in. Recap video out.", CTAs, `HeroStage`, three measured stats | no (contains `HeroStage`) |
| `HowItWorks` | `#how` | Five steps, each with "You" and "Narrator" lines and a real screenshot or recording; steps 2 and 3 carry the "Stops here so you can check" squiggle; step 5 is a rendered frame with MP4/SRT/PNG chips | no (contains `LoopVideo`) |
| `Narrators` | `#narrators` | `NarratorTabs`: The Riot, Descent, The Witness | client |
| `Memory` | | Cast faces (5 characters, reference thumbnails) and the stored story summary and open threads | no |
| `EditingRoom` | | Dark band: four editor features plus the editor recording | no (contains `LoopVideo`) |
| `LongRecaps` | | Mosaic of five generated recap thumbnails (one large) | no |
| `Compare` | `#compare` | Table: by hand / hire an editor / AI recap sites / Narrator | no |
| `Pricing` | `#pricing` | Models and usage screenshots, bullets, bar chart of a 100-chapter month | no |
| `Faq` | `#faq` | Native `<details>`, the first open | no |
| `Final` | `#join` | Closing CTA, fan of three thumbnails | no |
| `Footer` | | Links (beta, anchors, Account, Privacy, Sign in) and copyright | no |

Only three files are client components: `HeroStage`, `NarratorTabs` and `media.tsx`. Everything else is server-rendered static markup. The Pricing bar widths and figures are literal constants in `Pricing.tsx` (`BARS`), not in `data.ts`.

## Media components

- **`LoopVideo`**: silent, `muted loop playsInline preload="none"` with a poster. `useAutoplayInView` uses an `IntersectionObserver` (threshold 0.35) to play only while on screen and pause otherwise, so off-screen clips cost no decoding. With `prefers-reduced-motion: reduce` the hook never plays, so the poster stays.
- **`CaptionedPlayer`**: a narrated clip with subtitles. It starts muted (browsers only autoplay silent video). "Hear it" sets `video.muted = false` as a property (React does not sync the attribute after mount), restarts from 0 and plays, and the button becomes "Sound on" (`aria-pressed`). `onTimeUpdate` finds the last cue whose `start` has passed (`findLastIndex`, with 50 ms slack) and shows its text. Give it a `key` per clip so switching narrators starts silent from the first line.
- **`HeroStage`**: the raw chapter strip (`strip.webp`, `STRIP.width` x `STRIP.height`) on the left, the hero player on the right. The player's `onCue` sets `cue`; the strip translates by `-max(0, box.top - 3)%` (percent of the strip's own height, so box tops line up) and the `cue`-th detected box lights up. `STRIP.boxes[i]` is the panel narrated by `HERO.cues[i]`. The strip is `aria-hidden`.
- **`NarratorTabs`**: WAI-ARIA vertical tablist with roving `tabIndex`; Arrow keys, Home, End. Selected narrator drives a `CaptionedPlayer` (keyed by narrator id), a voice line and a provenance note.

Below the fold uses `next/image` for screenshots and thumbnails (with `sizes`). Two decorative images (`HeroStage` strip, `Final` fan) use plain `<img>` with an eslint-disable comment explaining why.

## Assets in `public/home/`

| Files | What | Source (per `components/home/data.ts` comments and `docs/HOMEPAGE.md`) |
|---|---|---|
| `hero.mp4`, `hero.jpg` | First 27 s (six panels) of the rendered video of The Mafia Nanny ch. 38, chosen for a 3 s first panel so the strip moves early | the desktop app's own rendered chapter video |
| `strip.webp` | Raw chapter strip, y 4870-15360 of the 800 x 105,251 px ch. 38 image, saved at 400 px wide | the app's stored raw chapter image, cropped |
| `narrator-riot|descent|witness.mp4/.jpg` | Real narrator clips with sound (Mad Demon ch. 1, Rendezvous ch. 1, The Mafia Nanny ch. 37) | rendered videos from the app |
| `app-chunk`, `app-narration`, `app-editor` (`.mp4` + `.jpg`; editor also `.webp`) | Screen recordings of chunk review, narration and the editor | captured from the running desktop app over CDP (`Page.startScreencast`, then ffmpeg), per the plan in `docs/HOMEPAGE.md` section 4 |
| `app-browse|cast|models|pipeline|usage|videos.webp` | App screenshots | captured from the desktop app |
| `cast-<id>-<n>.webp` | Cast faces (davina, angelini, mikey, nico, val) | character reference crops from the app's cast registry |
| `recap-0..4.webp` | Thumbnails of five stitched recaps of The Mafia Nanny | output of the app's thumbnail stage |

The captions (`cues`) are the narration rows for each clip, timed the way the desktop's `srt.ts` times subtitles, so the words line up with the voice. Stats ("5:49", "$0.30", "15 min") were measured on a 69-panel chapter of The Mafia Nanny on 28 Sep 2026 from the app's usage ledger, and the page says so in a footnote.

There is no capture or export script in the repository: `docs/HOMEPAGE.md` suggested `tools/record/` "if it's kept at all", and it was not kept. To refresh media, re-record from the desktop app and replace files under the same names; dimensions are hard-coded in `data.ts` (`w`/`h`), so keep aspect ratios or update them.

## Data changes: where to edit

| Change | Edit |
|---|---|
| A step's text, time or media | `STEPS` in `data.ts` (step 5 is hand-written in `HowItWorks.tsx`) |
| Narrator clips and captions | `NARRATORS` in `data.ts` |
| Stats, cast, story memory | `STATS`, `CAST`, `STORY` |
| Comparison table, FAQ | `COMPARE`, `FAQ` |
| Pricing bars and figures | `BARS` in `Pricing.tsx` |
| Editor feature list | `FEATURES` in `EditingRoom.tsx` |

## Gotchas

- **Publishing blocker (from `docs/HOMEPAGE.md`):** panels, faces and thumbnails are from commercial webtoons; a rights decision is needed before treating the page as public-safe.
- The brand is spelled "Narrator" (two r's) in all user-visible copy; package names and folders stay `narator`.
- Pick a hero chapter whose first panel is short: the strip only moves when the second cue starts, and Mad Demon ch. 1's 9.5 s opening line left it still while visitors scrolled past.
- Media is served from the repo (`public/`) through Vercel, not R2 as `docs/HOMEPAGE.md` section 5 planned, and clips are MP4 only (no WebM). The largest files are `app-chunk.mp4` (2.3 MB) and `hero.mp4` (1.6 MB), over the 1.5 MB per clip budget in section 4.
- FAQ copy and the nav's "Join the beta" link are asserted by `apps/web/e2e/home.spec.ts` (headings, `/beta` href, video `src` values); edit copy and tests together.
- The homepage has its own light-only CSS variables scoped to `.site` in `home.module.css`, separate from the global tokens (see [styling.md](styling.md)).
- `app-pipeline.webp`, `app-videos.webp` and `app-editor.webp` in `public/home/` are not referenced by any component (about 8 MB total is shipped, but these add weight for nothing).
- Layout breakpoints use container queries (`@container (max-width: 1000px)` and `640px`) against `.site`, which sets `container-type: inline-size`, not viewport media queries. Only reduced-motion is a media query.
