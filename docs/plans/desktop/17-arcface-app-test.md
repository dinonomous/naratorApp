# 17. Testing the fine-tuned face encoder in the app (True Beauty)

Plan 16 trained a face encoder (ArcFace loss, "arc-1.0"). It is already wired into the dev app. This plan
tests it on a series it has never seen, inside the real app, against stock CLIP on the same faces.

Written 2026-10-14 for an agent (Sonnet) to carry out. Read all of it before starting.

## The one rule about cost

**No paid model call without asking the user first, in chat, and waiting for a yes.** The paid stages are
`vision`, `narration` (which also runs castResolve, the LLM that names face groups), `tts` with Sarvam,
`thumbnail` and anything else that reads an API key. The user is on a free Gemini tier.

Everything this plan needs is free and local:

| Step | Paid? |
|---|---|
| Adding the series, syncing and scraping chapters | free (web scraping) |
| `chunk` (panel detection) | free, local ONNX |
| `castId` (face detection, encoding, naming, grouping) | free, local ONNX. A run **stops on its own after castId** (`REVIEW_AFTER` in `apps/desktop/main/pipeline/types.ts`) |
| Tagging faces by hand, re-identify, rebuild face vectors | free, local |
| `vision`, `narration`, castResolve | **PAID: do not start** |

Naming the first chapter: do it **by hand** (tag faces through the app, see "Driving the app"). The plan
does not use the narrator/castResolve. If you think an LLM step is needed anywhere, stop and ask the user.

## Why this series

**True Beauty** by Yaongyi (Webtoons, English, free on the web for Episodes 0 to 7).

- **It is about makeup.** The heroine, Jugyeong Lim, is bullied bare-faced in middle school (Episode 1)
  and reinvents herself with makeup for high school. Plan 16's objective names makeup explicitly, and this
  is the hardest version of it: the same girl, with and without makeup, a few years apart.
- **Not in the training data.** Checked against `training/faceid/datasets/full/manifest.jsonl`: no True
  Beauty character was pulled.
- **Documented per episode.** The fan wiki lists every character in every episode, in order of appearance,
  with a reference picture for each character.
- Full-colour webtoon like the Mafia bench, so the art style matches the app's main use.

Wiki: https://true-beauty.fandom.com/wiki/True_Beauty
Webtoons: https://www.webtoons.com/en/romance/truebeauty/list?title_no=1436 (the web shows Episodes 0 to 7;
"Episode 0" is `episode_no=1`, so check how the app numbers chapters and keep a mapping).

## Ground truth from the wiki (read 2026-10-14)

Characters per episode, in order of appearance, from `https://true-beauty.fandom.com/wiki/Episode_<n>`:

| Episode | Characters |
|---|---|
| 0 | Jugyeong Lim; unnamed man; barista; Woong; "XX Han" (pictured); department representative; unnamed woman (pictured); Jugyeong's mother (mentioned only) |
| 1 | unnamed guitarist; unnamed singer; Jugyeong Lim; middle-school bullies (Jeonghye, Minah); unnamed girls; guy from the cafeteria; Semi Lee; unnamed girls; Jugyeong's mother; Heegyeong Lim; Juyoung Lim; unnamed woman (pictured) |
| 2 | Jugyeong Lim; Juyoung Lim |
| 3 | Jugyeong Lim; Juyoung Lim; Chaerin Ahn; Sua Kang; boy at the comic shop |
| 4 | Jugyeong Lim; **Suho Lee (first appearance)**; Juyoung Lim; Jugyeong's mother; Chaerin Ahn; Sua Kang; Joonwoo Han; Heegyeong Lim |
| 5 | Jugyeong Lim; Sua Kang; Taehoon; Heegyeong Lim; Suho Lee |
| 6 | Jugyeong Lim; Suho Lee; Sua Kang; Taehoon; Joonwoo Han; Chaerin Ahn (title page only) |
| 7 | Jugyeong Lim; Suho Lee; Heegyeong Lim (flashback); Juyoung Lim; Sua Kang |

Character pages with a picture and a description: `https://true-beauty.fandom.com/wiki/<Name>` for
`Jugyeong_Lim`, `Suho_Lee`, `Sua_Kang`, `Juyoung_Lim` (brother), `Heegyeong_Lim` (sister), `Chaerin_Ahn`,
`Taehoon`, `Joonwoo_Han`, `Semi_Lee`. Notes from those pages:

- **Jugyeong:** with makeup: large light-brown eyes (coloured lenses), long hair, thin straight brows.
  Bare-faced she looks very different. The wiki's own episode summaries say which panels are which.
- **Suho:** tall, dark ash-brown hair, light hazel eyes, usually a stoic face.
- **Sua:** black bob with a fringe, dark eyes.
- **Chaerin:** red hair, auburn eyes.
- **Juyoung** (brother): brown hair over the forehead, brown eyes. **Heegyeong** (sister): short black hair
  parted on one side.
- **Joonwoo Han:** black hair falling over the right side, round dark glasses.

fandom.com refuses plain fetches (HTTP 402). Read it in the built-in browser (`mcp__Claude_Browser__*`).
Read each episode's Summary there too, so you know the story while labelling.

**These lists are the starting point, not the answer.** The wiki can miss a face (a crowd, a reflection, a
phone screen). Every face's true label is decided by looking at its crop, using the wiki to put names to
faces. Unnamed people (barista, bullies, girls in a crowd) are labelled `__extra__`; a face that is not a
face is `__nonface__`.

## What is being measured

On the same detected boxes, for each encoder (`arc-1.0`, then stock CLIP):

1. **Known faces named right / wrong / left unnamed.** A known face is one of a character already enrolled.
2. **New characters claimed:** a face of a character NOT yet enrolled that got someone's name. Suho in
   Episode 4 is the main test: he is new there and must stay unnamed until enrolled.
3. **Extras named:** an `__extra__` face that got a name.
4. **Makeup:** Jugyeong is enrolled ONLY from bare-faced Episode 1 crops. How often is made-up Jugyeong
   (Episodes 0 and 2 to 7) named right? This is the headline number for the user.
5. **Grouping of unnamed faces:** are Suho's unnamed Episode 4 faces put in one group, without strangers?

Plan 16's targets (on the Mafia bench; used here as a yardstick only): known right ≥ 85%, wrong ≤ 2%, new
characters claimed ≤ 10%.

## Before anything: protect the user's data

1. Make sure the app is not running (`pgrep -af "[n]extron|[e]lectron/dist"`). If it is, ask the user.
2. Back up the live dev DB, with the app stopped. In dev, userData is `~/.config/my-nextron-app (development)/`
   (main.ts adds " (development)"; the folder without it is an old, small DB). Copy `app.db`, and `app.db-wal` /
   `app.db-shm` if present, to `app.db.before-plan17` etc. in the same folder.
3. Confirm the encoder in place:
   `sha256sum apps/desktop/resources/models/vision_model.onnx` must start `89caf3f994baec4f` (arc-1.0).
   The stock file is at `apps/desktop/tools/eval-out/face-bench/models/clip-shipped/vision_model.onnx`
   (starts `fd6e1402a588`). Note: the dev app tags vectors by this file's hash
   (`faceEmbedding.embeddingModel()`), so swapping files is safe; vectors are never mixed.
4. Baseline checks: `pnpm -C apps/desktop typecheck` and `pnpm -C apps/desktop check` pass. Do not edit app
   code in this plan. If the app has a bug that blocks the test, stop and report it.

## Driving the app

Start it with `pnpm dev` from the repo root (renderer on :8888, Chrome DevTools protocol on :5858). The
memory note `electron-cdp-verification` and CLAUDE.md "Gotchas" explain the traps: `unset
ELECTRON_RUN_AS_NODE` first, pick the CDP target whose url starts `http://localhost:8888` (never the
DevTools one), and kill leftovers by PID, not with a broad `pkill`.

Two ways to act, use whichever is clearer per step:

- **The UI**, through clicks dispatched over CDP, with screenshots to check (`Page.captureScreenshot`).
- **tRPC directly** from the renderer page: `window.trpc.<router>.<procedure>.query/mutate(...)`. The ones
  this plan needs:
  - `sources.search` / `sources.getSeries` / `sources.getChapters` and the Browse page flow to add the series,
    `series.syncChapters(slug)`, `chapters.scrapeAndRegister`.
  - `pipeline.runChunk({ seriesSlug, chapterNumber })`, then `pipeline.run({ seriesSlug, chapterNumber,
    fromStage: 'castId' })`. A run stops after castId by itself (review checkpoint). **Check the job list
    afterwards: if anything past castId started, cancel it at once with `pipeline.cancel` and tell the user.**
    `run` requires sign-in only when auth is on; in dev it is off unless `NARATOR_AUTH=on`.
  - `characters.assignDetectedFace({ faceId, name })`: tags a detected face as a character (creates the
    cast member and a reference). This is how you name faces by hand.
  - `characters.refreshEmbeddings(slug)`, `characters.reidentifySeries(slug)`, `characters.list(slug)`.

To READ results, use a **copy** of the DB, never the live file (CLAUDE.md rule):
`cp "$HOME/.config/my-nextron-app (development)/app.db" <scratch>/plan17.db` (with the -wal file, or stop the app first),
then query it with better-sqlite3 from `apps/desktop` (`NODE_PATH=apps/desktop/node_modules node -e ...`;
there is no sqlite3 CLI). Tables: `panel_faces` (box, `name`, `best`, `gap`, `group_id`, `embedding_model`),
`panels`, `chapters`, `cast_members`, `cast_member_refs`, `face_groups`.

To SEE faces: cut each `panel_faces` box out of its panel (the media server serves `/panel/<panelId>`; the
box is in panel-crop pixels) and make contact sheets, one per chapter, each crop labelled with its face id
and the app's name. Put them under a scratch folder, not in the repo. `training/faceid/build_dataset.py`
`sheet()` is a model to copy.

## Phase A: set up the series (free)

1. Add True Beauty from the Webtoons source and register Episodes 0 to 7.
2. Run `chunk` on all eight. Look at one chapter's panels in the app: if panels look badly cut, report it
   (panel detection is not under test, but bad panels make faces disappear).
3. Run `castId` on **Episode 1 only** (the naming chapter). It detects and encodes every face; with no cast
   yet it can name nobody.

## Phase B: name Episode 1 by hand (free)

1. Make the Episode 1 contact sheet. Using the wiki pictures and the Episode 1 summary, label every face.
2. Tag with `characters.assignDetectedFace` **2 to 4 clear faces per named character**: Jugyeong (bare-faced,
   this is the point), her mother, Heegyeong, Juyoung, Semi Lee if her face is identifiable. Bullies and
   unnamed people are NOT enrolled.
3. Do not enrol from later episodes in this phase. The makeup question depends on Jugyeong's references
   being bare-faced only.
4. Write down every enrolment: face id, name, why (which wiki picture or summary line).

## Phase C: label the ground truth for Episodes 0 and 2 to 7 (free, careful work)

Before the app names anything there, run `castId` on Episodes 0 and 2 to 7 (it will now name faces with
the enrolled cast), copy the DB, and make the contact sheets. Then label **every** face by eye, ignoring the
app's names: character name, `__extra__`, or `__nonface__`, plus a `makeup` / `bare` tag on every Jugyeong
face. Save it as `ground-truth.json`: `{ faceId: { label, chapter, tags[] } }`.

Rules:
- Use the wiki per-episode lists and summaries to know who CAN be in an episode.
- When you cannot tell who a face is, label it `__unsure__`; it is left out of scoring. Do not guess.
- Label from the crop and its panel, not from the app's name (otherwise the test grades itself).

## Phase D: score arc-1.0 (free)

From the DB copy, compare each face's `name` with its label. Count: known right / wrong / unnamed, new
characters claimed (Suho and anyone else not enrolled), extras named, Jugyeong-with-makeup named right, and
whether Suho's Episode 4 faces share a group. Save the per-face table and the counts.

Then, as a user would: enrol **Suho, Sua and Chaerin** from 2 to 3 clear Episode 4 faces each, run
`characters.reidentifySeries(slug)` (re-identification only: no re-detection, no paid call), copy the DB
and score Episodes 5 to 7 again. Record which numbers moved.

**Before Phase E, save the per-face names** (both passes) to a file: re-identifying with the other encoder
overwrites the app's model-made names (hand-tagged ones are kept).

## Phase E: the same faces with stock CLIP (free)

1. Stop the app. Swap the encoder: copy
   `apps/desktop/tools/eval-out/face-bench/models/clip-shipped/vision_model.onnx` over
   `apps/desktop/resources/models/vision_model.onnx` (keep arc-1.0 at
   `apps/desktop/tools/eval-out/face-bench/models/arc-1.0/vision_model.onnx`). Check the hash.
2. Start the app. `characters.refreshEmbeddings(slug)` re-encodes every stored face and reference IN PLACE
   with the stock encoder (same boxes, names kept). The toast/return value says how many faces.
3. Keep the enrolment exactly as it ended in Phase D (Suho, Sua and Chaerin enrolled), so this compares with
   the Phase D **second** pass. Comparing the first pass too would mean removing and re-adding those
   references; skip it and say so in the report.
4. `characters.reidentifySeries(slug)`, copy the DB, score with the same `ground-truth.json`.
5. Swap arc-1.0 back in, `refreshEmbeddings` again, and confirm the hash. **Leave the app on arc-1.0**,
   which is how the user set it up.

## Phase F: report (to the user, and a file)

Write `docs/plans/desktop/17-arcface-app-test-results.md`:

- A table: arc-1.0 vs stock CLIP, same faces, for every measure above, with counts (not only percentages).
- The makeup result on its own line: made-up Jugyeong named right, arc-1.0 vs stock, from bare-faced
  references only.
- Suho in Episode 4: named as someone (wrong) or left unnamed, per encoder; grouped or not.
- The 5 to 10 worst mistakes per encoder, each with face id, chapter, the wrong name and a one-line reason
  if visible (angle, crowd, flashback, tiny face). Contact sheets of those faces in the scratch folder.
- Anything that broke or looked wrong in the app, with exact steps.
- What was NOT tested and why.

Be honest about size: about 8 episodes is a few hundred faces at most, so a difference of a few faces is
noise. Say so when it is.

Then tell the user in chat, briefly, and point to the file. Do not commit unless the user asks.

## Stop and ask the user if

- any step would start `vision`, `narration`, castResolve or any other paid call;
- the series cannot be added or scraped (Webtoons may change; another fully documented series is the fallback,
  ask before switching);
- the live DB looks different from what this plan expects, or a step would delete user data;
- the app needs a code change to continue.
