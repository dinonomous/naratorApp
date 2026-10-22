# 22 — Range intro: a cold-open hook cut from the range's own panels

**Status:** built 2026-10-18, uncommitted. The user cut three extras: **thumbnail match, YouTube chapters and the
full beat editor** (swap panel / reorder / per-beat effect). Beats can only be edited and removed. The motion is chosen by
code (`introEffect`). Decisions taken with the recommended answers: recap panels from chapters **before** the range, ask
defaults to `none`, no music bed (stage 5 not built). `pnpm typecheck`, `lint` and `check` (incl. `introScript.check.ts`,
the db usage pin) pass. Verified in the dev app over CDP:
- save validation (a hook line on a pre-range panel is refused with the reason);
- `previewIntro` rendered a 5-beat intro in 14 s, with the same format as the chapter videos (1920×1080, 120 fps,
  24 kHz mono AAC); the second call was a cache hit (70 ms);
- frames show motion, the blur fill and the watermark;
- the card in light and dark.

**Redesigned 2026-10-18 after the user's reference transcript** (Duke Pendragon recap: a ~50 s scene from
after the body swap, then "So, what exactly happened to him? Well, to find out, we have to rewind a bit", and
the story starts):
- The hook is ONE scene from inside the video where a character is in an unexplained state, told as story in
  the series' narration voice. Lines go up to 26 words, ~55 s and 140 words in total.
- A required `pivot` (Rewind) line names the question. It, or the recap's last line, leads into chapter one's
  actual first recorded narration line, which the prompt now carries.
- `introGraph.ts`: scope → pickScene → write → check → revise (once). pickScene reads every panel's stored
  narration, dialogue and scene (~55k tokens for 6 chapters). The writer reads the chosen scene uncapped.
- The user rejected tool-calling agents (context, loop and cost complexity), so it is a fixed graph like the
  thumbnail's.
- Checked on a copy of the DB, with a subagent standing in for the model at each step. Chapters 1–6 picked a
  ch3 scene (the driver's gun and the two million), not the last chapter. The Chapters 7–12 hook first
  answered its own question; a rule fixed it. Both final scripts are saved to ranges 2 and 3 in the dev DB.

**Concat cost, measured:** the intro plus range 3's six chapters (29 min) concatenated with the real fast path in 27 s.
The video is stream-copied because the intro clips share the chapters' encode, and only the audio is re-encoded.

**Not yet verified:** a `generateIntro` through the app's own model, and `saveSrt` on a range rendered with the
intro.

**Where the build differs from the design below:** subtitle data has its own migration (0045: `intro_cues`,
`video_intro_key`) because the dev DB had already applied 0044. `introPanels` returns only the allowed sets. When a
recap was asked for but nothing before the range has a summary, the generator writes a hook and saves `intro_style='hook'`,
and the card toasts why.

## What the user asked for

- Range videos (several chapters stitched together) already **end** with an outro. They should also **start** with an intro,
  made the same way: generated, reviewed and edited by the creator, then rendered into the range video.
- The intro is built from **panels taken from across the range's chapters**, not from a stock background.
- Purpose: **retention.** The first 30 seconds decide whether YouTube keeps recommending the video.
- Two styles: **hook**, or **hook + a recap of the parts before this one**.
- An optional **subscribe** ask, plus other asks like it.
- An optional **direction** text area that steers the intro, like the outro's and the thumbnail's.
- Ideas beyond these are welcome. No AI slop in the writing or in the code.

## Research: how a hook intro is built

| Source | What it says | What we take from it |
|---|---|---|
| YouTube Studio, "key moments for audience retention" ([Help](https://support.google.com/youtube/answer/9314415)) | Studio reports **Intro** as the share of viewers still watching at 30 s. A high value means the first 30 s matched what the thumbnail and title promised. | The first 30 s is the measured window. **The intro must open on the moment the thumbnail sells.** |
| Retention guides ([OutlierKit](https://outlierkit.com/resources/youtube-hooks-and-retention/), [Subscribr](https://subscribr.ai/p/youtube-analytics-improve-video-hooks-intros), [GetResponse](https://www.getresponse.com/blog/youtube-hacks)) | A hook runs 10–15 s, and the whole intro 20–30 s at most. Prove the promise at once, say why it matters, then a one-line roadmap. Killers: a greeting, backstory, a detailed table of contents, a held-back finale. Losing more than 40% in the first 30 s means the intro needs work. | Hook: 3–5 beats, 10–15 s. Whole intro capped at ~35 s. No greeting, no "in this video", no series name. |
| Faceless-channel advice (same OutlierKit page; [retention editing](https://framosynthcomm.lovable.app/blog/retention-editing-first-30-seconds)) | Change what is on screen every 5–10 s. Never open on a static frame: movement signals energy before a word lands. | **One panel per spoken line, each line short (≤ 14 words ≈ 4 s).** Hook beats get a push-in or a fast-slow pull-back, never `none`. |
| Cold open / flash-forward ([Creator Essentials](https://www.creatoressentials.com/glossary/cold-open/); Breaking Bad teaser study, [Cinergie](https://cinergie.unibo.it/article/view/6844)) | A cold open begins mid-conflict, before any branding. A flash-forward shows a later event first, then rewinds. TV keeps the **recap** ("previously on") separate from the **teaser**. | Hook = a flash-forward to the range's peak. A recap is a separate block that follows it. The seam between them is a single rewind line. |
| Subscribe timing ([Vizard](https://vizard.ai/blog/best-time-to-ask-for-youtube-subscription), [TubeMilestone](https://tubemilestone.com/blog/youtube-intro-hook-viewers)) | Asking to subscribe before giving value makes viewers leave. Asks convert best after the value, near the end. | **The ask is off by default.** When on, it is one clause that comes **after** the hook, never first. A *comment question* ask ("tell me who you think…") costs less than a subscribe ask and seeds the comments. |
| Our own reference measurement (memory: reference-channel analysis, opening-hook deferred) | The reference recap channels front-load energy, then drop into plain fast reported speech. They never quote dialogue. | Hook lines are short and urgent. Recap lines use reported speech and never quote. |

**The rule that matters most:** *tease, never resolve.* The hook shows the crisis at the range's peak, never its outcome,
and every promise it makes is paid off **inside this video**. Hook panels are therefore picked only from the range's own
chapters, so the promise cannot point outside it.

## How it fits what exists

| Need | Already here | Reuse |
|---|---|---|
| Find the range's peak across N chapters | Thumbnail graph: `scope → shortlist` loop narrows a big range on stored chapter summaries; `buildDigest` + the hook pick read panel lines | Export the narrowing as one function (`narrowRange`) and call it from the intro. Do not rebuild it |
| `chapter:panel` refs → real panels | `parsePanelRef`, `resolveRefPanels` (thumbnail) | Same |
| What came before the range | `chapter_summaries` (type `story`) for chapters before the range's first | Read the last N. **Not** `story_state.totalSummary`: it can already contain the range's own chapters, which spoils the hook |
| Voice a line with emotion pacing | `synthesizeAdHocAudio(text, emotion, intensity)` (the outro uses it) | Same, once per beat |
| Render one panel with motion | `buildScene` + `renderPanelClip` + `cleanedPanelRawWithStatus` + the watermark | Same calls as `renderChapterVideo`. Intro clips look like chapter clips, cleaned and watermarked alike |
| Pick the motion | `VideoEffect`: `push-in`, `fast-slow-pullback`, `sweep`, `auto`… | Chosen per beat. No new effect kinds |
| Join clips | `ffmpegConcat`, then `rebuildFullRecapVideo` (handles mixed audio formats) | Same |
| Estimate a line's length before voicing | `estimateSpeechSeconds` (clipPlan.ts) | Live duration counter in the editor |
| Creator direction, fenced and capped | `directionBlock` pattern in `prompts/outro.ts` | Same pattern. The hard rules come after it |
| Range UI | `RangeCard.tsx`: Thumbnail and Outro panels | A third panel, **Intro** |

**New dependency edge:** `video → thumbnail` (`narrowRange`, `buildDigest`, `parsePanelRef`). Add it to the CLAUDE.md
import-rules list. The intro lives in `features/video/`, next to the outro. If a third feature ever needs range reading,
it moves to `shared/`.

## Design

### The script

The model returns beats. Each beat is **one spoken line over one panel**:

```ts
// features/video/introScript.ts — pure, import-free (tools/checks/introScript.check.ts)
type IntroPart = 'hook' | 'recap' | 'ask'
interface IntroBeat {
  part: IntroPart
  panelId: number          // resolved from the model's "ch:panel" ref; the ref itself is not kept
  text: string             // spoken; plain text, no tags
  emotion: Emotion         // narration's EMOTIONS, drives pacing via applyChunkPacing
  intensity: number        // 0..1
  effect: VideoEffect      // hook defaults push-in / fast-slow-pullback, recap 'auto'
}
interface IntroScript { version: 1; beats: IntroBeat[] }
```

Order is fixed by code, not trusted from the model: `hook… → [ask] → recap…` for `hook_recap`, and `hook… → [ask]` for
`hook`. The chapters then follow, and the last recap line is the rewind into the range's first chapter.

`normalizeScript(raw, allowed)` does **all** of the validation, in one place, and is used by both the generator and the
editor's save:

- It drops beats whose panel is not allowed. Hook panels must belong to the range's chapters. Recap panels must belong to
  chapters before it. Panels must have a bbox.
- It drops repeated panels.
- It caps words per beat (hook ≤ 12, recap ≤ 14, ask ≤ 15) and beats per part (hook 3–5, recap ≤ 5, ask ≤ 1).
- It caps the total spoken estimate at `INTRO.maxSeconds` (35).
- It clamps emotion and intensity.

The generator retries once if the result has no usable hook beats (`accept`), then fails with a message the creator can
act on.

### Generation (`features/video/intro.ts`)

1. **Span.** Ranges up to `detailChapters` chapters are read in full. Bigger ranges go through `narrowRange`, the
   thumbnail's narrowing, unchanged.
2. **Inputs to one picker call** (slot `general`, label `intro`, usage stage `intro`):
   - the range digest;
   - for `hook_recap`, the story summaries of up to `INTRO.recapChapters` (8) chapters before the range, plus a sampled
     digest of their panels so recap beats can name real panels;
   - **the thumbnail's moment, when the range has one** (see "Thumbnail match" below);
   - style, ask kind and direction.
3. **Prompt** (`features/video/prompts/intro.ts`, pure). Craft rules, written as rules and not as stock example lines,
   because a demonstrated line comes back verbatim (the format-contamination finding):
   - Open mid-moment, in the present tense, on the range's highest-stakes beat. No greeting, no channel or series name, no
     "in this video".
   - **Tease, don't resolve.** Never state how the peak ends. Never use a panel that shows the outcome.
   - Each hook beat raises the question further, and the last one leaves it open.
   - Recap: only events from before the range, in reported speech, no quotes, names as the narration uses them. Its last
     line hands off into where the first chapter starts.
   - Ask, when on: one clause, after the hook, in the channel's voice. `comment` asks a real question about this range's
     cliffhanger.
   - Banned stock phrases, with the same reasoning as the outro: "welcome back", "in today's video", "little did he know",
     "you won't believe", "buckle up", "but to understand", "smash", "don't forget to", "make sure to".
   - `LANGUAGE_BLOCK[config.narrationLanguage]`, like the outro.
   - The creator's direction sits fenced **before** the hard rules. The rules win.
4. `normalizeScript`, then save to `chapter_ranges.intro_script`. Nothing is voiced or rendered yet. The creator reviews
   it first, as with the outro and narration everywhere else.

### Thumbnail match

The intro's first beat should show the moment the thumbnail sells, because the Intro metric measures exactly that match.
The thumbnail graph already decides this moment (`pick.hook`, `pick.panelRefs`) and then throws it away.

- Return the pick from `generateThumbnailImage`.
- `chapterRanges.generateThumbnail` saves it as `chapter_ranges.thumbnail_hook` (JSON `{ hook, panelIds }`).
- The intro prompt gets "the thumbnail shows: … — open on this moment", and `panelIds[0]` is offered as the first hook
  panel.
- An uploaded or edited thumbnail clears `thumbnail_hook`, because the saved moment may no longer be what is shown.

### Render (`features/video/introRender.ts`)

For each beat:

1. `synthesizeAdHocAudio(text, emotion, intensity)`.
2. `cleanedPanelRawWithStatus(panel)`.
3. `buildScene(w, h, { duration: audio + INTRO.beatPad, emotion, effect, direction alternating, crossfadeDur: 0 })`.
4. `renderPanelClip(…, watermark)`.

The clips are joined with `ffmpegConcat`. Hard cuts inside the hook: the cadence is the point. A single fade into the
first chapter.

**The intro is cached as an asset**, so a preview and the final render share one render:

- `chapter_ranges.intro_asset_id` (generated) and `intro_key`.
- The key is a hash of the script, each panel's bbox and effective trim, the voice `profileKey`, the clean key and the
  watermark key.
- `render` prepends the intro asset when its key matches, and re-renders it otherwise.
- The new asset FK goes into **both** `assetUsage.ts` and `sweepOrphanedAssets()`. `db.check.ts` pins this.

At render time, beats whose panel no longer qualifies (the range lost a chapter, or a panel was deleted) are dropped with
a warning. If no hook is left, the intro is skipped and the range renders without it, with a toast that says why. It
never fails the render, the same contract as the outro.

### What else changes in `chapterRanges`

- `saveSrt`: every chapter cue is offset by the intro's measured length, and each intro beat gets its own cue, from its
  own measured audio duration. Without this, the subtitles of every range with an intro are off by 30 s.
- **New: `youtubeChapters(rangeId)`.** It returns `0:00 Intro`, `0:31 Chapter 13`, … from the same probed lengths
  `saveSrt` uses. The UI copies it for the video description. YouTube chapters let viewers skip around instead of leaving.
  This is cheap and helps retention directly.
- `generateIntro({ id, style?, ask?, direction? })`: given values are saved first, the same contract as `generateOutro`.
- `update` takes `introScript` (normalized on the way in) and `introEnabled`.

### Schema (`chapter_ranges`, one migration)

| Column | Type | Meaning |
|---|---|---|
| `intro_enabled` | int bool, default 0 | Render includes the intro. Lets the creator keep a script but render without it |
| `intro_style` | text `'hook' \| 'hook_recap'`, default `'hook_recap'` | Falls back to `hook` at generate time when nothing before the range has a summary, and says so |
| `intro_ask` | text `'none' \| 'subscribe' \| 'comment'`, default `'none'` | See research |
| `intro_prompt` | text, default `''` | Creator direction, capped at `MAX_INTRO_DIRECTION` (500) |
| `intro_script` | text JSON, null | `IntroScript` |
| `intro_asset_id` / `intro_key` | text FK / text | Render cache |
| `thumbnail_hook` | text JSON, null | See "Thumbnail match" |

All the tuning numbers (word caps, beat counts, `maxSeconds`, `beatPad`, `recapChapters`) live in one
`features/video/intro.config.ts`, like `music.config.ts`.

### UI (`RangeCard.tsx` → a new `components/series/RangeIntro.tsx`)

A third toggle next to Thumbnail and Outro: **Intro** (lucide `Clapperboard`). It contains:

- **Style:** a `Segmented` control, *Hook* or *Hook + previously*. The second is disabled, with the reason as a tooltip,
  when the range starts at chapter 1 or nothing before it has a summary.
- **Ask:** a `Segmented` control, *None* / *Subscribe* / *Comment question*. A one-line note under *Subscribe*: "Asks
  before the story has delivered usually cost viewers. It's placed after the hook."
- **Direction:** a textarea with a counter, saved on Generate, the same as the outro's.
- **Generate / Write another.**
- **The beat list**, the actual editor:
  - one row per beat with the panel thumbnail (`/panel/<id>`), a part tag (`order-tag`-style: Hook / Ask / Previously),
    the line in a `.caption-box` (editable, serif) and the emotion chip (`emotionLook`);
  - an effect select;
  - **Swap panel**, which opens a popover grid of the allowed panels for that part (range panels for hook beats, earlier
    chapters for recap beats);
  - move up/down within its part, and delete.
- A live footer: `≈ 24 s · 7 beats`, from `estimateSpeechSeconds`. It turns warning-coloured past `maxSeconds`.
- **Preview:** renders only the intro (the cached asset) and plays it inline. The **Include in render** switch is
  `intro_enabled`.
- **Copy YouTube chapters** in the range's action row.
- Loading state: a skeleton shaped like the beat list. Check light and dark over CDP before reporting.

## Stages

| # | Scope | Checks |
|---|---|---|
| 1 | Schema + migration. `intro.config.ts`, `introScript.ts` (types, `normalizeScript`, ordering, duration estimate), `prompts/intro.ts`. Asset FK added to `assetUsage` + the sweep | `tools/checks/introScript.check.ts`: caps, ordering, disallowed or duplicate panels dropped, empty-hook rejection. `introPrompt.check.ts`: the direction is fenced before the rules, the language block, the ask variants. `db.check.ts`: FK pin. `pnpm typecheck && pnpm check` |
| 2 | `narrowRange` exported from the thumbnail graph (`thumbnailGraph.check.ts` stays green). `intro.ts` generator. `thumbnail_hook` saved by `generateThumbnail`. `chapterRanges.generateIntro` + `update` fields | Stub-model check of the generator's ref resolution and the retry. **One** real generate on a dev range only with the user's go (paid call) |
| 3 | `introRender.ts` + cache key. `render` prepends. `saveSrt` offsets plus intro cues. `youtubeChapters` | Harness render of a 3-beat intro on a COPY of the dev DB (local Kokoro, no paid calls). ffprobe: the canvas, fps and audio match the chapter clips. The SRT offset is checked against the probed intro length |
| 4 | `RangeIntro.tsx` editor, preview, the include switch, copy chapters | `pnpm lint`. Screenshots in light and dark over CDP. A ponytail review of the diff |
| 5 *(optional, user's call)* | A music bed under the intro from the tagged library (a `hype`/`tension` track, gain from `music_analysis`), mixed with `mixFilterGraph` + `mixAudioLayers` over the intro asset only | Mix check on the harness intro |

**Cost per generate:** one `general`-slot call, plus the thumbnail's shortlist calls for ranges over 10 chapters. Voicing
is local Kokoro (free), or Sarvam when `TTS_PROVIDER=sarvam`.

## Not in this plan

- **A part card** ("Chapters 13–18" text over the seam). It needs a second overlay input in `renderPanelClip`. Add it if
  the creator asks after seeing the intro. The thumbnail already carries the part label.
- **Splitting one line across two panels.** Short lines over one panel each give the 3–4 s cadence without cutting audio
  mid-word.
- **A chapter-level cold open.** That is the separate, deferred narration-prompt work (`isChapterOpen` in
  `prompts/narration.ts`). This plan touches only range videos.

## Decisions for the user (recommended answer first)

1. **Recap panels:** from the chapters **before** the range (a real "previously", with its own footage), or only from the
   range's chapters? Recommended: before. Range panels in the recap would spoil the hook.
2. **Ask default:** `none` (recommended, from the research), or `subscribe`?
3. **Stage 5 music bed:** build it now, or after the intro has been heard?
