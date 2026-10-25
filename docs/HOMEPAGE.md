# Homepage plan: narrator.dineshwar.me

**Status:** written 2026-09-29. Plan and design only. Nothing in `apps/web` is built yet.

The design is a canvas: https://claude.ai/artifact/5RKvDGDCddy7QxKdQAcA3u. It has four boards:

- the homepage, desktop and phone;
- the beta application form (`/beta`), desktop and phone.

Each pair comes from one responsive file.

**Narator is in closed beta.** There's no public download. The page has one job: get a recap-channel creator to apply for the beta (§6). It shows what they do and what Narator does, step by step, and how that compares with the tools they use today.

**Main competitors:**

- [MagaRecap](https://magarecap.com/)
- [RecapManga](https://recapmanga.com/)
- [FluxNote](https://fluxnote.io/)

Fiverr editors and doing it by hand are the other two alternatives the page compares against.

---

## 1. Research

### 1.1 What sets Narator apart

Taken from the code, not the roadmap. Each item is something the homepage can show.

| # | Feature | Where it lives | Competitors |
|---|---|---|---|
| 1 | **Cast memory.** Face matching across chapters, and a new face named once is remembered | `features/cast`, stages `castId` / `castResolve` | No one advertises it. OCR tools (Aniflow) read text, not faces |
| 2 | **Story memory.** Narration is written with the running story in mind | `narration/storyMemory.ts`, `chapter_summaries` | Not offered |
| 3 | **Five narrators matched to genre** (Ghost, Herald, Witness, Descent, Riot), tuned against top channels' pacing: reported speech, not quoted dialogue | `narration/prompts/personality/` | Competitors offer "voices", not narration styles |
| 4 | **Review stops before any AI spend** (panels, faces) | `REVIEW_AFTER`, chunk is its own run | None. Everyone else is upload, then wait |
| 5 | **Edit one line, re-voice only that line** | `narrationRefresh.ts` | Fiverr: ask for a revision |
| 6 | **Full editor**: timeline, camera moves, SFX that cross cuts | `renderer/components/editor`, `video/scene.ts` | RecapSynth hands you a project file for Premiere instead |
| 7 | **Music scored by mood** from your own library, loudness-matched | `features/music` | Not offered |
| 8 | **Long recaps**: stitch any chapter range into one video, with end credits | `pipeline/routers/chapterRanges.ts` | Not offered. This is the dominant format on big recap channels |
| 9 | **Thumbnail that reads the whole arc** | `features/thumbnail/graph.ts` | RecapDrop makes a thumbnail per video |
| 10 | **YouTube subtitles** timed to the voice (about 0.09 s off) | `video/srt.ts` | Rarely mentioned |
| 11 | **Real panels, not redrawn art** | the whole pipeline | RecapDrop, Revid and FluxNote generate new images |
| 12 | **Runs on your computer.** Files stay local, the English voice is free and local (Kokoro) | architecture | Web tools keep your files on their servers |
| 13 | **Hindi** narration and voice | Sarvam (REMOVED in plan 25; other languages are paused) | Not seen elsewhere |

### 1.2 Cost: measured, not estimated

This comes from the `llm_calls` ledger in the dev DB. It covers one full chapter (the-mafia-nanny-legacy ch. 37, 69 panels, 2026-09-28):

| Stage | Model | Cost | Machine time |
|---|---|---|---|
| Chunk (panels) | local YOLO | $0 | 32 s |
| Cast ID (faces) | local | $0 | 2 min 13 s |
| Vision | gemini-3.8-flash via OpenRouter | $0.210 | 1 min 05 s |
| Narration | kimi-k2.5 + gemini-3.5-flash-lite | $0.090 | 5 min 31 s |
| TTS | Kokoro, local | $0 | 1 min 06 s |
| Video | ffmpeg, local | $0 | 4 min 31 s |
| Cast names | gemini-3.5-flash-lite | $0.002 | 4 s |
| **Total** | | **$0.302** | **about 15 min** |

The output was 5 min 49 s of narrated video. Across 16 other chapters of the same series, videos ran 6 to 8 minutes.

**Caveats before these numbers go public:**

- It is **one** chapter. Measure 10 or more across genres and publish a range ("$0.20 to $0.40").
- The first narration attempt was cancelled, so the 5 min 31 s is the retry.
- Hindi uses Sarvam TTS, which is billed per character. The "voice is free" claim is English-only.

### 1.3 Pricing landscape (public listings, Sept 2026)

**The three named competitors all cap usage.** That cap is the whole contrast of our pricing section.

| | Plans (monthly) | What a plan covers | Per chapter | Notes |
|---|---|---|---|---|
| **MagaRecap** | $25 / $49 / $99 | AI scripts for about 50 / 120 / 290 chapters (credits; "no fixed number of videos") | about $0.34 to $0.50, **scripts only** | 7-day trial with 3,000 credits. Crop, script, voice, motion, render. Claims 90 s |
| **RecapManga** | $12 / $25 / $49, or one-time $5 / $15 packs | 300 / 900 / 2,250 "Mana"; **1 panel = 1 Mana**; they estimate about 20 / 45 / 90 chapters | $0.022 to $0.04 **a panel**. Our 69-panel chapter would cost $1.50 to $2.76 | Uploads 25 panels at a time. 5 styles, 60+ voices, word-level SRT, browser render. "Fair-use scoring" |
| **FluxNote** | $0 / $14 / $28 / $70 / $140 | 1 / 20 / 40 / 80 / 150 videos | $0.70 to $0.93 a video | **Generated art, not the comic.** 720p free, 1080p paid, 4K from $70 |
| **Narator** | **none: bring your own model** | **no cap** | **about $0.30 in AI usage** | Pay the provider directly |

The homepage chart "A busy month: 100 chapters" compares them on one scale:

| Option | Cost for 100 chapters | Basis |
|---|---|---|
| Narator | about $30 | AI usage |
| MagaRecap | $49 | Plus plan, scripts only |
| RecapManga | $49 + top-ups | S-Class covers about 90 |
| FluxNote | $140 | Ultra plan |

Everything is drawn to one scale, with direct labels and a dated source line.

Other options, for reference:

| Option | Price | Per video | Notes |
|---|---|---|---|
| Fiverr editors | $5 to $40 a video, or about $2.50/min | $5 to $40 | 24 h or longer turnaround |
| RecapDrop | $23 / $37 / $77 / $200 a month for 10 / 30 / 60 / 150 videos | $1.23 to $2.30 | Generates **new art**, not source panels. About 25 min a video. Curated series catalogue only |
| RecapSynth | $0 / $4.99 / $9.99 / $14.99 a month for 1 / 5 / 16 / 36 videos | about $0.42 to $1 | Outputs a **project file** (.otioz) to finish in Premiere, Resolve or CapCut. Watermark on the lower tiers. Claims manual work takes "20+ hours" a video |
| MagaRecap | credits, price not listed | ? | Claims 90 s. Crop, script, voice, motion, render |
| MemeReactor | per page analysed, prepaid credits | ? | Handles diagonal panels. Slow zoom only |
| FluxNote, Revid | subscriptions | ? | Text to generated video. Not the real comic |
| Aniflow | free, open source | $0 | Windows only. YOLOv8 + OCR + Edge TTS + MoviePy. No memory and no editor |
| **Narator** | **[PLAN PRICE] + about $0.30 AI a chapter (bring your own key)** | **about $0.30 + plan share** | |

**Pricing model: bring your own model, no chapter limit** (decided 2026-09-29).

- The page headline: *"Go wild. Pay only for what you use."*
- The user pastes a key from OpenRouter, Gemini or Sarvam, picks a model per slot (`shared/settings/slots.ts`), and pays the provider directly.
- Narator never counts chapters.
- Supporting facts, all true in the code today:
  - any OpenRouter model;
  - a different model per step;
  - model changes apply from the next stage, with no restart;
  - every call and its cost is shown on the Usage page;
  - panels, faces, the English voice and video are local and free.

**Still open:** whether an app fee arrives after the beta. The page currently implies none. If one is planned, the chart needs a "+ plan" row before launch, or the "pay only for what you use" line becomes untrue.

### 1.4 Quality

The quality claims the page makes are the ones we can prove:

- **Narration craft.** Scored per 1,000 words against ManhwaRecapZone and Mamoru transcripts (see the memory note on the reference-channel analysis). The page says "retells what characters said instead of reading dialogue aloud, the way the best recap channels do". That is the measured reported-speech target.
- **Subtitle timing:** about 0.09 s against the voice (`srt.ts` header).
- **Music level:** a bed lands at −30.09 LUFS against a −30 target (CLAUDE.md).

What the page must **not** claim until measured: panel detection accuracy, face-matching accuracy, and "better than competitor X" quality. The fix is **samples**. Put 3 real before-and-after clips on the page (one per genre), from series whose rights holders allow it, or from our own commissioned strip (see §4).

Sources:
- [RecapSynth pricing](https://www.recapsynth.com/pricing) and [home](https://www.recapsynth.com/home)
- [RecapDrop](https://www.recapdrop.com/)
- [MemeReactor](https://memereactor.ai/manga-recap-maker)
- [MagaRecap](https://magarecap.com/)
- [Aniflow](https://github.com/Ylaney6/Aniflow)
- [Revid](https://www.revid.ai/tools/create-manga-video)
- [FluxNote guide](https://fluxnote.io/guides/ai-workflow-manhwa-recap-channel)
- Fiverr listings: [$40](https://www.fiverr.com/imparthasensei/make-manhwa-recap-videos), [$10](https://www.fiverr.com/muneebfahim/manhwa-manga-recap-video), [with voiceover](https://www.fiverr.com/amanverma289/do-manhwa-video-editing-with-script-and-voice-included)

---

## 2. User flow

```mermaid
flowchart LR
  A[Lands on home<br>YouTube, Reddit, search] --> B{Hero: gets it<br>in 5 seconds?}
  B -- watches demo loop --> C[How it works<br>5 steps]
  B -- skeptical --> D[Compare table]
  C --> E[Narrators<br>tries tabs]
  E --> F[Pricing<br>30 cents a chapter]
  D --> F
  F --> G[Join the beta<br>/beta, 10 questions]
  G --> G2[Email code<br>verified]
  G2 --> G3[Application saved<br>you get an email]
  G3 --> G4[You approve<br>admin sets beta role]
  G4 --> G5[Invite email<br>download link]
  G5 --> H[Install, open app]
  H --> I[Sign in<br>same email, PKCE loopback]
  I --> J[Settings: add AI key<br>guided]
  J --> K[First chapter<br>paste link]
  K --> L[Review panels, faces]
  L --> M[First video<br>the aha moment]
```

Every "Download" CTA on the page is now **"Join the closed beta"** and links to `/beta`. "Sign in" stays in the nav for approved testers.

**Where people drop off, and the fix for each:**

- **Download, then an empty app.** The app should open on a sample chapter that is already chunked, so the first run shows the review UI straight away.
- **The API key step.** This is the biggest cliff with bring-your-own-key. Link straight to OpenRouter key creation, and show the cost before it is spent. The pricing section's per-stage bars exist to pre-sell this step.
- **Sign-in before trying anything.** Auth gates pipeline runs (`requireSignedIn`). Consider letting the sample chapter play unsigned.

**CTA placement.**

- Nav: "Download" is always visible.
- Hero: the seal-red primary CTA.
- Pricing: download and sign in.
- Final band: one button per OS.
- The Download button detects the OS (`navigator.userAgentData.platform`, with the UA as fallback) and names it ("Download for Windows"). The other two OSes are small links.

---

## 3. Page design

The canvas is the source of truth. Section order and what each section proves:

| # | Section | Proves | Interaction |
|---|---|---|---|
| 0 | Sticky nav | | Anchor links. "Join the beta" is always visible |
| 1 | **Hero**: "Chapter in. Recap video out." with the narrator's pitch in a caption box | What it is | **The machine**: a looping animation of a strip being cut into panels, faces tagged, a panel read, a line written and voiced, then played as video. The stage clock uses the real measured times |
| 2 | Proof strip: 5:49 / $0.30 / 15 min, set as SFX lettering on slanted panels | It's real, and cheap | Static, with a dated footnote |
| 3 | **How it works**: 5 steps, each "You" vs "Narator", with a stage-coloured UI panel and its measured time | How little you do | Each UI panel becomes a screen recording (§4). Review stops use the app's squiggle |
| 4 | Narrators: 5 tabs, the same panel, different line | Quality and range | Tabs (ARIA tablist). The lines are real examples from the prompts |
| 5 | Memory: cast cards + story-so-far captions | The moat | Static |
| 6 | Editing room (dark, like the app's editor) | Control | Recording of the timeline |
| 7 | Long recaps: 40 chapter tiles to one bar to a thumbnail | The format big channels live on | Could animate the merge on scroll |
| 8 | Compare: 4 ways, 8 rows | Why switch | Table scrolls sideways on a phone |
| 9 | Pricing: "Go wild. Pay only for what you use." A bring-your-own-model card, the cost of one chapter by stage, and a 100-chapter chart against MagaRecap, RecapManga and FluxNote | No cap, and 30 cents is real | Bars drawn to one scale |
| 10 | FAQ | Objections: hardware, sources, editing, Hindi, privacy, rights | Native `<details>` |
| 11 | Final band (seal red): "Tonight's chapter is already out." | Urgency, recap culture | "Join the closed beta" |

**Design language.** It extends the app's ink & paper look without copying it. The page reads like a webtoon episode:

- **Panels:** ink-bordered sections, with slanted gutters on the proof strip.
- **Narrator's voice:** always in a cream caption box (Newsreader).
- **Big numbers:** set as sound-effect lettering (Dela Gothic One, rotated, with a stage-coloured hard shadow).
- **Stage colours:** each step uses its stage's pastel from `renderer/styles/globals.css`, so the site and the app share one colour vocabulary.
- **Seal red:** only on the logo, the primary CTA and the final band.
- **Type:** Figtree for UI, Geist Mono for measured figures.
- **Placeholder art:** no copyrighted panels are used in the design. Screentone, speed lines and silhouettes stand in until licensed samples exist.

**Copy rules** (the user's own brief):

- Plain words, not developer terms. "Check the faces", not "castId". "Reading panels", not "vision".
- Every number is measured, and has a date or source next to it.

---

## 4. Screen recordings: shot list

The homepage is a product page, so every frame should sell the feature, not prove it. Don't put series names, chapter numbers, timings or costs on screen.

**Format for every shot**
- 16:9 at 1920×1080. Every frame on the page is 16:9 now, the editor included.
- Light theme, except the editor (always dark).
- 8 to 15 s, a seamless loop, no sound. Step 5 is the exception: it's a rendered video *with* audio.
- Export an MP4 (H.264), aim for under 3 MB. I make the poster frame and wire it in.
- Use a chapter that's already processed. Don't run paid stages just to record.

| # | File | Where on the page | What to show |
|---|---|---|---|
| 1 | `step-1-library.mp4` | Step 1: Every series, already in your library | Browse: search a series, the MangaDex/Webtoons results appear, click Follow, and a new chapter shows up in the library |
| 2 | `step-2-panels.mp4` | Step 2: Automatic panel extraction | The chapter strip with panel boxes appearing down it in order. End with one quick box nudge (the "you can adjust" note) |
| 3 | `step-3-cast.mp4` | Step 3: Automatic cast registry | The Cast tab: faces grouping under names, then one new face being named in a single click |
| 4 | `step-4-story.mp4` | Step 4: Storytelling | The narration view scrolling, with captions beside their panels. Edit one line and it re-voices |
| 5 | `step-5-render.mp4` | Step 5: Voiced, scored and rendered (optional) | Already covered by a live demo built from a real clip. Only record this if you want the in-app render progress instead |
| 6 | `step-6-thumbnail.mp4` | Step 6: Thumbnails | The thumbnail feed: hook picked, then the image renders. Speed up the waiting |
| 7 | `editor.mp4` | The editor (full width, 16:9) | The whole editor window: scrub the timeline, change a camera move, drop in a sound effect |
| 8 | `hero.mp4` (optional) | Hero | A better 30 s recap opening. Must have audio, and tell me the caption timings or give me the chapter so I can pull them |

Drop the files in `apps/web/public/home/` and I'll switch `data.ts` over to them. Steps 1, 3 and 6 change from images to video at that point.

**Recording the Electron app with Cursorful**
- Cursorful's auto-zoom only follows clicks inside a Chrome tab, because extensions can't see mouse events outside the browser. Narrator is an Electron window, so record it as a window or the screen and add the zooms by hand in Cursorful's editor afterwards.
- Steps:
  1. Install Cursorful from the Chrome Web Store (Chrome, Edge or Brave).
  2. Start the app with `NARATOR_AUTH=off pnpm dev` and maximise it on a 1920×1080 display, or use F11 for fullscreen.
  3. Click Cursorful's icon, choose **Window** (or **Entire screen**), and pick the Narrator window. On Wayland the system portal asks which window to share.
  4. Do the shot slowly, with deliberate clicks, then stop.
  5. In the editor, add a zoom segment on the timeline at each moment that matters, set the export to 16:9 at 1080p, and export.
- If window capture shows black: the app runs under XWayland (`--ozone-platform=x11`), so pick **Entire screen** instead.

**Sources shown publicly.** Name only MangaDex and Webtoons. Never Asura, which is a scanlation site.

---

## 5. Building it in `apps/web`

`apps/web` is Next 16 and React 19. **Read `node_modules/next/dist/docs/` first**, as the web app's `AGENTS.md` asks.

1. **Tokens.** Add the stage colours, `--cap`, `--tone` and the Dela Gothic One and Geist Mono fonts to `styles/globals.css` and `app/layout.tsx` (`next/font/google`). The site stays light-only apart from the dark editing-room band, which uses local tokens.
2. **Structure.** Keep everything in `app/page.tsx` as server components, one component per section in `app/(home)/`. Only three need client islands:
   - `HeroMachine` (the phase loop);
   - `NarratorTabs`;
   - `DownloadButton` (OS detection).
   The rest is static HTML and CSS: no animation library, no carousel.
3. **Recordings.** Use `<video autoplay muted loop playsinline preload="none" poster>`, mounted by an `IntersectionObserver` and paused offscreen. Host them on the existing R2 bucket (LICENSING.md D5), not in the repo.
4. **Metadata.** Add OG image, title and description (`metadata` export), plus `SoftwareApplication` JSON-LD with the price once decided.
5. **Tests.**
   - A Playwright smoke test in `e2e/`: the page renders, the nav anchors scroll, the narrator tabs switch, and Download goes to the right OS link.
   - A Lighthouse budget: LCP under 2.0 s on the hero (the machine is CSS, not video, precisely so the first frame is instant).
6. **Downloads.** Point at signed installer URLs from the release pipeline, which isn't built yet (LICENSING.md §8, packaging).

**Decisions before building:**

- Whether an app fee follows the beta (§1.3).
- House demo series (§4).
- Min specs line in the FAQ.
- Whether the sample chapter plays signed-out.

---

## 6. Beta application form (`/beta`)

The design is the "Join the beta" boards on the canvas. It is a working prototype: every step, the keyboard shortcuts and the validation run there. The code step accepts any 6 digits, because no email is sent from the canvas.

### 6.1 How it feels

- **One question per screen.** Lettered answers (press A to I) and Enter to continue. A single-choice answer moves on by itself after 0.4 s. Back is always there.
- **Progress** is a strip of 10 numbered panels in the header, like a webtoon strip.
- **The form narrates the applicant.** A caption box beside the question is written live by **The Riot** (the comedy narrator), reacting to each answer. For example, after "100k or more": *"Six figures. We will be addressing Mira as 'boss' from here on."* It's the product showing off while people fill in a form, and it keeps the tone casual. On a phone the caption sits above the question.
- **The end screen** sums up the answers as one narrator caption. It also says the invite goes to the verified email.

### 6.2 Questions

| # | Question | Type | Required | Why we ask |
|---|---|---|---|---|
| 1 | What should we call you? | text | yes | Personal invite |
| 2 | Where should the invite land? + 6-digit code | email + OTP | yes | Verified contact, no bots |
| 3 | Where will your recaps live? YouTube, Shorts, TikTok, Reels, Facebook, other + channel link | multi-choice + URL | no | Your ask: where the output goes |
| 4 | How big is the channel? Idea, <1k, 1k to 10k, 10k to 100k, 100k+ | single | yes | Prioritise batches |
| 5 | How do you make recaps today? By hand, editor, MagaRecap/RecapManga/FluxNote, not started | single | yes | Competitive intel |
| 6 | What do you recap? 9 genres | multi | yes | Which narrator gets stress-tested |
| 7 | Chapters a week? 1 to 5 … 50+ ("Go wild") | single | yes | Load and cost expectations |
| 8 | Narration language? English, Hindi, both, other (text) | single | yes | Hindi needs Sarvam |
| 9 | What computer? Windows, macOS, Linux, not sure | single | yes | Which beta build to send |
| 10 | Anything else? | textarea | no | Pain points, in their own words |

### 6.3 Backend: reuse what `apps/api` already has

No new email or auth code is needed.

1. **Email step.**
   - Call `authClient.emailOtp.sendVerificationOtp({ email, type: "sign-in" })` with a Turnstile token, exactly like `app/sign-in/page.tsx`. It is already rate-limited, Turnstile-gated and sent through Resend.
   - The email subject is "Your sign-in code". Pass the OTP `type` through to `sendVerificationOTP` so a beta applicant gets beta copy instead.
2. **Code step.**
   - Call `authClient.signIn.emailOtp({ email, otp })`. This creates or signs in the account, so the applicant leaves with a session cookie.
   - Their email is now verified by construction, and approving them later is a flag on an account that already exists.
3. **Submit.** `POST /v1/beta/applications` behind `requireUser`, which already accepts the cookie.
   - Store the answers in a new D1 table `beta_applications`: `user_id` unique, `answers` JSON validated by zod, `status` (`pending`, `invited` or `declined`) and timestamps.
   - Repeat submits upsert, which is what "Edit my answers" does.
4. **Notify you.**
   - Straight after the insert, send one Resend email to `BETA_NOTIFY_TO` (a new wrangler var, set to your address). It reads as a short summary: name, email, channel link, size, volume, language, OS and notes.
   - Send the applicant a "you're on the list" email.
   - If Resend fails, keep the row and log the error. The table is the record; the email is only a nudge.
5. **Invite.**
   - Approve by setting the admin plugin's `role` to `beta` (the `admin()` plugin is already installed, and the role is already copied into the access token as a claim).
   - A small admin route or the Better Auth admin API flips `status` to `invited` and sends the invite email with the download link.
6. **Gate the desktop.** `requireSignedIn` in `features/account/session.ts` also checks for the beta role while the beta is closed. The claim is already in the JWT, so this is one comparison.

### 6.4 Tests

In `apps/api/tests` (vitest, pool-workers):

- a signed-out POST is rejected with 401;
- invalid answers get a 400;
- a repeat submit upserts;
- the notify email is attempted, and a Resend failure still leaves the row.

In `apps/web/e2e` (Playwright):

- the full 10 steps, keyboard only, using the dev OTP that `auth.ts` logs when `RESEND_API_KEY` is unset;
- a back-and-edit path.

### 6.5 Privacy

- The privacy page gains one line: what the beta form stores, and that it's deleted with the account.
- The answers are the applicant's own survey data, never pipeline content. The telemetry allowlist in `telemetryEvents.ts` is unaffected.

---

## 7. Build stages

Started 2026-09-29. Sonnet `stage-implementer` builds each stage; Opus verifies it.

**Status (2026-09-30): all four stages built and verified.** Not committed or deployed.

- API: 52 vitest tests.
- Web: 12 Playwright tests.
- Desktop: typecheck, lint and `pnpm check` green.

**Homepage rebuilt 2026-09-30 on real app output**, after the user rejected the placeholder art. Every image, clip, caption and number now comes from the desktop app's own database and storage. Assets are in `apps/web/public/home/` (8 MB):

- **Hero:** the rendered Return of the Mad Demon ch. 1 video, with captions timed like `video/srt.ts`. Beside it, the raw strip with the chunk stage's real boxes, stepping in sync with the voice.
- **Narrators:** three real narrator clips with sound.
- **Screen recordings:** chunk review, narration and editor, captured over CDP.
- **Screenshots:** browse, cast, models and usage.
- **Memory:** real cast faces and the stored story memory.
- **Long recaps:** five generated recap thumbnails.

**Publishing blocker:** the panels, faces and thumbnails are from commercial webtoons. Get the user's rights decision before this goes public.

Brand is **Narrator** (two r's) in all user-visible copy. The package names and folders stay `narator`.

Stage 4 changed from the table below. The gate is **server-side**: `POST /v1/devices` returns 403 `beta_invite_required` while `BETA_CLOSED="true"` (production), unless the role is `beta` or `admin`. The desktop shows a `not_invited` screen with "Check again", which force-refreshes the token.

**Design source:** the canvas files, copied to `/tmp/claude-1000/-home-dineshwar-Documents-GitHub-naratorApp/8933ada9-cd04-4a69-b8fa-ebe4c78f1c26/scratchpad/home/project/` (`Main.dc.html` = homepage, `Beta.dc.html` = form). The canvas URL above is the canonical copy.

| # | Stage | Scope | Done means |
|---|---|---|---|
| 1 | API (`apps/api`) | `beta_applications` table + migration; `POST /v1/beta/applications`; `GET /v1/admin/beta` + `POST /v1/admin/beta/:userId/invite` (admin role only); notify, confirm and invite emails via Resend; `BETA_NOTIFY_TO` secret | `pnpm -C apps/api typecheck && pnpm -C apps/api test` green, with the new tests |
| 2 | Homepage (`apps/web` `/`) | Port `Main.dc.html` to Next: server components + 2 client islands (hero machine, narrator tabs) | `pnpm -C apps/web typecheck && lint && test:e2e` green; home e2e spec |
| 3 | Beta form (`apps/web` `/beta`, `/admin/beta`) | Port `Beta.dc.html`, wired to the email code + stage 1 API; minimal admin list + Invite button | Same checks; the full 10-step e2e, keyboard only, with the real OTP |
| 4 | Desktop gate | Packaged app requires role `beta` or `admin` (JWT claim) while the beta is closed | `pnpm typecheck && pnpm check` |

### Answer contract (stage 1 validates, stage 3 sends)

```ts
{
  name: string,             // 1-80, trimmed
  platforms: ("youtube"|"shorts"|"tiktok"|"reels"|"facebook"|"other")[],  // may be empty
  link?: string,            // <= 200, optional
  size: "idea"|"lt1k"|"1k_10k"|"10k_100k"|"100k_plus",
  method: "by_hand"|"editor"|"ai_tool"|"not_started",
  genres: ("action"|"power_fantasy"|"murim"|"romance"|"drama"|"horror"|"comedy"|"isekai"|"other")[],  // >= 1
  volume: "1_5"|"5_20"|"20_50"|"50_plus",
  lang: "en"|"hi"|"both"|"other",
  langOther?: string,       // <= 40, only meaningful when lang = "other"
  os: "windows"|"macos"|"linux"|"unsure",
  notes?: string            // <= 2000
}
```

The applicant's email is never taken from the body. It is the signed-in user's verified email.

## 8. Feature round, 2026-10-24

Two sections and copy for the features built since the rewrite:

- **Text removal** (`CleanFrames.tsx`, `#clean`, after the agents section): a before/after slider (a native range input over two
  stacked images). The six `public/home/clean-*.webp` frames are True Beauty panels (Webtoons) run offline through the
  app's own clean path (PP-OCRv5 detector, `textMask`, LaMa), 16:9 crops of the video frame. The dev library's existing
  clean cache is all from a scanlation source, so none of it may be used here.
- **Claude Code / Codex** (`Agents.tsx`, `#agents`, third, right after How it works): plan 23 sold as "use the plan you already pay for".
  A diagram: the Claude and OpenAI marks (simple-icons path data, inlined) wired into the Narrator seal. Codex is named
  because Connect supports it, though no Codex tool call has been made yet (plan 23).
- Folded into existing sections: the frame model (step 2), name tags asking when unsure (step 3 note), clean art and the
  watermark (step 5), thumbnail review and repaint (step 6), voice profiles, watermark, long recaps and cold opens (editor
  grid), plus pricing bullets, one compare row and three FAQ entries.

## 9. Licensed sample art: Pepper&Carrot (2026-10-24)

The commercial-webtoon art (Mafia Nanny, Return of the Mad Demon, True Beauty) is being replaced with
[Pepper&Carrot](https://www.peppercarrot.com) by David Revoy, CC BY 4.0. The footer carries the credit; keep it.

- **Source:** episodes 31–34 (English hi-res pages, title banner and credits page dropped), relaid as vertical
  strips: each page is cut into panels on its white gutters (slanted ones included) and the panels stacked one per row,
  because the panel model is trained on webtoons and finds about 40% of a page layout's panels. Imported with the
  chapters page's new "Choose images…" (`chapters.importFiles`) as series `pepper-and-carrot`, chapters 1–4.
- **Panel boxes:** the model's own detections, with missed or merged ones fixed in the review step (`panels.add` /
  `updateBbox` / `remove`). Cayenne and Thyme were named once by hand; Pepper by castResolve.
- **Replaced:** hero clip + strip (ch. 1, panels 5–11: the strip moves within 2 s and no panel holds over 6 s; panel 1's 11 s hook line made visitors wait; cues from the app's SRT export), step 2 (live detection on ch. 4),
  step 3 (ch. 1 replay), step 4 and the editor (ch. 1), step 5 render (ch. 2), cast faces, text removal frames.
  Rendered with the app watermark switched off (the configured one is third-party fan art), then restored.
- **Ch. 3** was narrated through the app's MCP harness (plan 23) with Claude answering the requests, at no API cost; its
  vision pass is from OpenRouter and panels 14-18 failed there, so they have no narration. HOOKS are the two threads the
  story memory opened and paid off (ch. 2, 3); the heading says "set up, then paid off" because none is still open.
- **Kept by choice:** `step-1-library` (MangaDex browse, the user's call). **Still the old art:** `step-6-thumbnail` and
  `recap-*.webp`: the thumbnail image slot is OpenRouter-only, so they wait on credit.
- The recording scripts in `apps/desktop/tools/record/` now find the chunk canvas by its aria-label (the canvas renders
  the strip in virtualized bands); run them with a `python3` that has OpenCV.
