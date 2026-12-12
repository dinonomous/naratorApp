# Plan 37: Autonomy ("make the video of this series")

Status: PLANNED 2026-12-11. Nothing built.

## Why

The goal is to say "make the video of The Mafia Nanny from chapter 84". The app, with an MCP agent connected, then
pulls, chunks, names faces, narrates, voices and renders every chapter. No person steps in, and the output is as good
as today's.

This plan comes from ch77–83 of The Mafia Nanny, run over MCP with Claude as the model on 2026-12-11. It lists what a
person still did in those runs, or would have had to do.

| What a person did | Why | Stage |
|---|---|---|
| Signed in again (ch83 was refused) | A token refresh timed out while the app was busy, and nothing retried until the user clicked, 37 minutes later (F1) | L |
| Started each chapter, in order, and kept the agent's turn alive | The agent owns the plan. When its context runs out (this session compacted mid-ch82), the plan is lost | J |
| Decided ch64–73 are side stories and skipped them | The app has no notion of a filler chapter. The source's chapter title is fetched and thrown away | K |
| Checked faces at the castId review stop | `REVIEW_AFTER` stops every run after castId, even when nothing is in doubt | C |
| Noticed wrong cast facts and the lead's two names ("Mr. Angelini" and Gabriel) | Story memory never corrects a description written early. castResolve can name a new group but cannot rename a member | M |
| Pulled new chapters, re-ran chunking, fixed panel boxes and frames in the app | None of these are MCP tools | T, B |
| Chose range, intro, outro and thumbnail | Only a person picks them today. This is secondary: it takes little time | R |

## The shape

1. **The app is the fixed graph. Every judgement is a request kind.** The new checks (a face check, a chapter kind,
   a panel check, a frame check) are new request labels in the app's own pipeline: `faceCheck`, `chapterKind`,
   `panelCheck` and `frameCheck`. Either a Settings slot's API model or the MCP agent can answer any of them, through
   the same queue that `vision`, `narrate` and the others use today. These are not free-roaming tool-calling agents:
   the app decides what is asked, when, and what an answer may change. That is the fixed-graph rule from the range
   intro (plan 22), applied everywhere. It also means autonomy does not depend on MCP. An API-only run gets the same
   checks.
2. **The app owns the plan. Agents keep no state.** A durable *series job* holds the intent (which series, which
   chapters, what output), and the app works out the next step from it. An agent only answers requests. If the agent
   dies, its context compacts, or the app restarts, nothing is lost.
3. **Gates replace stops.** A stop pauses every run so a person can look. A gate continues when the evidence is
   clean and escalates only what is in doubt. People see a short list of flagged items, not every chapter.
4. **One number shows progress: interventions per chapter.** The job report counts every item it escalated to a
   person. The target is 0 on The Mafia Nanny ch84 onwards at today's output quality.

## Findings

### F1: why the app "panics and logs out" during heavy work

Evidence, from `~/.config/my-nextron-app (development)/logs/main.log`, 2026-12-11:

1. At 17:28:27 the session went `signed_in → offline` with "token refresh aborted due to timeout". At that moment the
   main process was blocked:
   - castResolve's `submit_response` took 19,806 ms;
   - the face index rebuilt twice.
2. `authedFetch` aborts after `REQUEST_TIMEOUT_MS = 15_000`. The likely mechanism: while the event loop is blocked,
   the abort timer and the response both queue up, and when the loop frees, the expired timer wins. So the refresh
   "times out" even though the server answered. The server had most likely already rotated the token.
3. At 17:28:50, 23 s later, ch83's `start_chapter_run` was refused (`NOT_READY`, `requireSignedIn`). That was still
   inside the 30 s replay window, so an automatic same-token retry at that point would most likely have recovered
   the session.
4. Nothing retries from `offline`. The user clicked retry at 18:05 (`account.retry`), 37 minutes later.
5. The server (`apps/api/src/services/auth.ts`, better-auth oauth-provider 1.7.6) has `refreshTokenReuseInterval: 30`.
   - Within 30 s, the same old refresh token gets the same response again (`getRefreshTokenRotationReplay`).
   - After 30 s, reusing it is treated as theft. The server revokes the whole token family and answers `invalid_grant`.
   - `performRefresh` then clears the stored token and goes `signed_out`. That was the "logout".

On 2026-12-02 several fast dev restarts (13:48, 14:29–14:30, 15:16) also started `checking → signed_out`. **Hypothesis,
not proven:** a process was killed after the server rotated the token but before the new one was stored. The next
launch then presented a spent token outside the 30 s window. It fails the same way as the 12-11 case, by a different
path.

So "heavy work" logs you out in two steps. A blocked event loop turns a slow refresh into a timeout, and the strict
30 s reuse window turns the late retry into a revoked family.

### F2: how an agent can drive a whole series reliably (research)

The question was what makes "the app plus a connected agent" a stable producer instead of a chat that has to be kept
alive.

| Option | Verdict | Why |
|---|---|---|
| **MCP sampling** (the server asks the client's model) | Dead end | Claude Code never supported it ([claude-code#1785](https://github.com/anthropics/claude-code/issues/1785)), and the [MCP 2026-07-28 spec](https://modelcontextprotocol.io/specification/2026-07-28/client/sampling) deprecates it (SEP-2577). |
| **The app spawns headless `claude -p` / `codex exec`, or a subscription Agent SDK** | Rejected earlier, still rejected | Anthropic's terms ban subscription OAuth inside third-party products, and you rejected app-spawned workers (plans 27 and 30). |
| **Claude Code Channels** (an MCP server pushes `notifications/claude/channel` into a running session) | Not a foundation. At most a dev-only "wake me" | See below. |
| **The app owns a durable job, and the session stays open (Stop hook) with per-chapter subagents** | **The design** | It uses only what works today: chained requests, `next_request` waiting, the `stop_check` Stop hook, and subagents with fresh context. |
| **The app answers with the slot's API model when no agent is there** (opt-in) | **The unattended fallback** | It is the only path that runs with no chat open at all. It bills your key, so it stays off unless you choose it. |

Why Channels can't carry this, from [the channels docs](https://code.claude.com/docs/en/channels) and
[the channels reference](https://code.claude.com/docs/en/channels-reference):

- **Stdio only.** Claude Code spawns the channel server as a subprocess. Narrator's MCP server is HTTP inside
  Electron on :47123, so a channel would need a separate stdio shim that bridges to the app.
- **A custom channel needs `--dangerously-load-development-channels`.** It is interactive-only (ignored with `-p` and
  the Agent SDK) and shows a confirmation dialog. It is a research preview: "the `--channels` flag syntax and protocol
  contract may change". Team and Enterprise orgs must also enable `channelsEnabled`.
- **Delivery is silent and unacknowledged.** Events are dropped with no error if the session didn't load the channel.
  They arrive only while a session is open. The docs don't say an idle session starts a turn, though their webhook
  example implies it.
- **"A server negotiating protocol revision 2026-07-28 is not registered as a channel."** The app uses
  `@modelcontextprotocol/server` 2.3.1 (SDK v2), so a shim on an older SDK would be needed even to try. Check which
  revision the app negotiates before anyone builds that.

What makes the chosen design stable:

- **Agent state is not needed.** Each request carries its whole prompt (images, story memory, schema). A worker that
  dies loses nothing, and `next_request` hands the same oldest waiting request to whoever asks next (plan 30).
- **The main session's context stays small.** The coordinating session never answers requests itself. It spawns
  workers with fresh context: 2–3 vision workers per chapter, as today, plus one narration-side worker per chapter for
  `narrate`, `tag`, `castResolve` and `summary`. Each worker returns one line. This session answered narration
  itself and compacted mid-ch82. With per-chapter workers, a 50-chapter job costs the coordinator about 50 short
  reports.
- **The turn stays open while the job has work.** `stop_check` blocks the Stop while the *series job* has chapters
  left, not only while the current run waits. The app starts chapter N+1 itself (`workAhead` already knows when N's
  model stages are done), so there is no "agent forgot to start the next chapter".

### F3: boxes from a model (for the chunk and frame checks)

Your idea: draw a grid with numbered scales, and have the model give two corners (top-left, bottom-right). The two
corners are right: an axis-aligned box needs nothing more. On the rest, my opinion is to keep the idea with three
refinements.

1. **Ask models to verify, not to generate.** Models are far more reliable at "is box 3 right? keep, drop, merge, or
   split?" and "which frame, A, B or C?" than at writing coordinates. The detector and framing already produce
   candidates, so draw them numbered on the image ([Set-of-Mark](https://arxiv.org/abs/2310.11441): numbered marks
   on regions lifted GPT-4V's grounding above a fine-tuned model on RefCOCOg). Ask for coordinates only for a panel
   the detector **missed**.
2. **Put the scale on rulers in the margins, not a grid over the art.** A coordinate scaffold does help
   ([SCAFFOLD](https://arxiv.org/abs/2402.12058), COLING 2025: a dot grid with coordinates beat chain-of-thought on
   11 benchmarks). But a grid drawn over a webtoon hides exactly the thin gutters and borders the model must see.
   Rulers on the top and left edges (outside the art), labelled 0–1000 every 100 with ticks every 50, give the same
   reference and cover nothing. Thin dotted guide lines every 250 are the most the art can take.
3. **Use named fields in normalized 0–1000, then snap with pixels.**
   - Ask for `{x1, y1, x2, y2}` on 0–1000, not a bare array. Gemini's native box order is `[ymin, xmin, ymax, xmax]`
     ([Gemini bounding boxes](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/bounding-box-detection)), so
     a positional array invites an axis swap.
   - Normalized coordinates also don't depend on the size a provider resized the image to.
   - Then snap each edge to the nearest gutter or border found in the pixels (`panelGeometry`'s gap split, framing's
     border search). Reject the box when an edge would move further than a tolerance: the model was wrong, not
     slightly off.
   - When precision still matters, zoom: send the region again with its own rulers.

On contact sheets (several images side by side, read as one), the savings depend on the provider:

- **Gemini** bills about 1,070 tokens per image whatever its size, so tiling 3–4 windows into one image saves real
  money there.
- **Claude** bills by pixels (about w·h/750), so tiling saves nothing. Only downscaling does.

So tile for Gemini slots and send separate, downscaled windows to Claude. Adjacent windows side by side also give the
model the continuity you mentioned, without padding.

### F4: grouping the vision stage's panels into one image (research, 2026-12-11)

**How vision sends panels today** (`features/vision/vision.ts`, `panelVision.ts`, `shared/llm/imageEncoding.ts`):
- Batches hold 6 panels (`PANEL_VISION_BATCH_SIZE`). Every batch after the first also carries the previous batch's
  last panel as a context image, so a request is up to 7 images.
- Each image is introduced by its own `--- Panel N ---` text label.
- Each panel is downscaled to 768 px wide (`PANEL_MAX_PX`), and to at most 8× that in height, as JPEG q85. Face tags
  are drawn on after the downscale.
- On The Mafia Nanny ch77–83 (447 vision panels), the panels as sent measure:
  - median 768 × 1,288 px;
  - largest 2,505 px tall;
  - 24 panels over 2,000 px tall.

**What grouping would save, by provider:**

| Provider | How it bills an image | One panel per image (today) | 6 panels in one image |
|---|---|---|---|
| Gemini 3 | A flat budget per image: `high` (default) 1,120 tokens, `medium` 560, `low` 280, settable per image ([media resolution](https://ai.google.dev/gemini-api/docs/media-resolution)) | 1,120 tokens per panel | ~187 tokens per panel |
| Claude, high-res tier ("Claude 4.7 and later") | 28 × 28 px patches; long edge ≤ 2,576 px and ≤ 4,784 patches ([vision](https://platform.claude.com/docs/en/build-with-claude/vision)) | ~1,200 tokens per panel; the model sees it 768 px wide (p10: 492) | ~413 tokens per panel; the model sees it **394 px** wide (p10: 255) |
| Claude, standard tier | ≤ 1,568 px and ≤ 1,568 patches | ~1,080 tokens per panel; 712 px wide | ~155 tokens per panel; **240 px** wide |

The Claude rows are computed on ch77–83's real panel sizes.

**Grouping is lower resolution in disguise.** The tokens saved are exactly the pixels each panel loses:
- On Gemini, a 6-panel sheet costs the same per panel as sending each panel at `low` (280 tokens).
- On Claude, the sheet equals sending each panel about half as wide.
- Each provider has a native knob for that trade (Gemini's per-image resolution; our own `PANEL_MAX_PX`). Those
  keep panel identity in text labels, keep the text-only panels interleaved, and keep one image per id.
- What the sheet adds is risk. Models read dense multi-panel layouts poorly (the [ComicsPAP](https://arxiv.org/abs/2503.08561)
  and [CHROMIC](https://aclanthology.org/2026.findings-acl.1268/) results). Reading order across cells is a new way to
  be wrong, and a panel id read from pixels replaces one given as text.
- [IG-VLM](https://arxiv.org/abs/2403.18406) shows a 3×2 frame grid works for video QA, but video QA needs no small
  text. Vision's job is dialogue, plus bubble tails for who speaks, which is the detail a downscale removes first.
- OpenRouter's [low-detail test](https://openrouter.ai/blog/insights/image-detail-low-cost/) on MMMU-Pro, a set that
  is 76% text and OCR:
  - gemini-3.5-flash lost only 2.2 points at low detail;
  - gpt-5.5 lost 13.8 points ("squint at small text").
  So whether Gemini can read our bubbles at a quarter of the tokens is a question to measure, not to assume.

**How harnesses keep many images stable, and where ours is exposed:**
- **Claude Code.** Once a conversation holds more than 20 images, any image over 2,000 px ends the session ("exceeds
  the dimension limit for many-image requests (2000px)", [claude-code#36535](https://github.com/anthropics/claude-code/issues/36535)).
  The API's documented limit for over 20 images is 3,000 px. A vision worker that answers 4+ batches holds over 20
  images, and our tall panels reach 2,505 px today; `MAX_ASPECT` allows up to 6,144. It hasn't fired in our
  transcripts yet, but it is a live risk.
- **Codex.** Its image util fits every image into **2048 × 768** before upload
  ([codex-utils-image](https://docs.rs/crate/codex-utils-image/latest/source/src/lib.rs)), so a 768 × 1,800 panel
  would reach the model about 330 px wide. That is true for attached files; whether it also applies to MCP tool-result
  images is unverified.
- **Anthropic's own advice for many images:** a text label before each image ("Image 1:"), which we already do.

**Verdict.** Don't switch the vision stage to sheets on faith. Measure three arms on hand-labelled panels, and keep
sheets for the places where small detail doesn't matter: the context image, and K2's first-panels look. Stage V1.

## Stages

Each stage follows `delegate-stage`: built by `stage-implementer`, verified before the next starts. No stage makes a
paid call to verify. MCP runs are answered by an agent.

### L1: The session survives a busy main process (desktop)

`features/account/session.ts`:

- **Retry a failed refresh with the same token.** On a timeout or network error, retry with the *same* refresh token
  at about 2 s, 5 s and 10 s. Inside the reuse window the server replays the response, so a refresh that
  "timed out" but went through is recovered. Don't rely on this alone: a loop still blocked past the window misses
  it, which is why L2 and L3 exist.
- **Never clear a token someone else already replaced.** On `invalid_grant`, re-read the stored token. If it differs
  from the one sent (another launch or an earlier attempt stored a newer one), try that one once instead of clearing.
- **Leave `offline` by itself.** Retry with backoff (30 s, 1, 2, 5, 10 min cap) and on `powerMonitor` resume, instead
  of waiting for a click.
- **Agent runs don't stop on a blip.** `requireSignedIn` accepts `offline && verifiedThisLaunch`, the rule
  `requireAccountForPaidCall` already uses. So a chapter start during a network blip doesn't refuse the agent. Ch83
  was refused 23 s into `offline`.

Check: `tools/checks/accountSession.check.ts`, with stub `fetch`. Four cases must pass:

1. A timeout, then success with the same token, ends `signed_in`.
2. `invalid_grant` after another writer stored a newer token does not clear it.
3. `offline` returns to `signed_in` with no call to `retry()`.
4. `requireSignedIn` passes when `offline` with `verifiedThisLaunch`.

Size: S.

### L2: A wider reuse window (apps/api, you deploy)

- `refreshTokenReuseInterval: 30 → 300`. This covers a restart or a stalled loop that L1's retries can't.
- Trade-off: for 5 minutes instead of 30 s, someone holding the *old* refresh token can replay it and get the *same*
  new pair. Reuse after the window still revokes the family. That is a small widening for a desktop app whose token
  sits sealed in `safeStorage`.
- The `apps/api` vitest suite gets one case: a replay at 4 minutes gets the same tokens, and at 6 minutes it revokes
  the family.
- The deploy is yours (docs/INFRA.md).

Size: S.

### L3: Stop blocking the main process for 20 s (desktop, measure first)

- Time the parts of castResolve's `submit_response` and of `faceIndex` rebuilds with log timings. The likely cause
  is the face index rebuilding with hub scores in JS on the main thread, twice in a row.
- Then, depending on what the timings show:
  - rebuild once per change instead of twice;
  - yield (`setImmediate`) between chunks;
  - or move hub scoring into the existing worker pool.
- This also fixes a frozen UI during castResolve, not only the logout.

Done when no single main-process task in a ch80-sized castResolve exceeds 2 s in the log.

Size: S–M.

### T1: The missing MCP tools (thin wrappers)

Every tool is a thin `createCaller` wrapper over a tRPC procedure that already exists. Anything that starts a run
stays a `pipeline/` procedure.

| Tool | Wraps | Notes |
|---|---|---|
| `list_source_chapters {slug}` | `sources.getChapters` | Number, **title**, upload date, and whether it is registered. This is how an agent sees new chapters and side-story titles |
| `pull_chapters {slug, numbers[]}` | `series.syncChapters` + `chapters.scrapeAndRegister` | One chapter at a time, in order (the sources layer is polite per host) |
| `run_chunk {slug, chapterNumber}` | `pipeline.runChunk` | Refused while a run is active. `start_chapter_run` never re-detects panels, so this is the only way to re-chunk |
| `set_chapter_kind {slug, chapterNumber, kind}` | K1's `chapters.update` | Records a person's or an agent's decision (`kind_source: 'user'`) |
| `get_panel_image {panelId, view: 'crop'\|'frame'}` | the media server's panel crop | Image content, like a vision request, so an agent can look before editing |
| `set_panel_boxes {chapter, boxes[]}`, `set_panel_frame {panelId, bbox}`, `auto_frame` | `panels.updateBboxes`, `panels.setTrimBbox`, `panels.autoFrame` | The same calls the chunk canvas and FramingEditor make |
| `add_series {source, externalId}` | `series.create` | "Make the video of X" needs the series to exist first |

Not new: **renaming a cast member already exists.** `update_cast_member {id, name, aliases}` renames and keeps the
old name as an alias. `merge_cast_members` needs `confirm: true`.

Check: extend the MCP tool check that lists tools and schemas, and do one live call of each read tool over the dev
app.

Size: M.

### X0: A new request kind, end to end (before any check is built)

"Any model can answer it" only holds once a label is wired through every layer. Today the four new kinds would fall
through the gaps. This stage does the wiring once, with a stub check, so K2, C2, B1 and B2 only add their prompt and
apply step.

- **Slot.** All four take images, so all four use the `vision` slot. That is their API path, and J4's fallback.
- **Stage mapping.** In `mcp/workAhead.ts`'s `LABEL_STAGE`:
  - `panelCheck` maps to `chunk`;
  - `faceCheck` and `frameCheck` map to `castId` (the auto frame is final once castId's bubbles exist);
  - `chapterKind` is asked by the series job between chunk and castId, so it maps to `chunk`.
- **Model stages.** `MODEL_STAGES` gains `chunk` and `castId` while their check is on. That makes `done:true` fire
  only once a chapter is past the last stage that can still ask a worker's labels. Otherwise a worker hears "done"
  while a check is pending.
- **Requests outside a run.** `chapterKind` comes from the series job, not from a chapter run. Its request carries
  the same `{seriesSlug, chapterNumber}` scope, and `workAhead`'s `runs` counts a running series job's current
  chapter. So a chapter-scoped worker is handed it and is not told "done" too early.
- **Routing.** A request goes to the agent queue when an agent started the run or the job, and to the slot's provider
  otherwise, the same rule the existing kinds follow.

Check: extend `tools/checks/agentQueue.check.ts`. A worker with each new label must:
- get its request;
- not hear `done` while its stage can still ask;
- hear `done` after.

Size: S–M.

### K1: Chapters know their title and kind

- Schema (`pnpm db:generate`):
  - `chapters.title`, from the source;
  - `chapters.kind`: `'main' | 'filler'`, default `'main'`;
  - `chapters.kind_source`: `'auto' | 'user'`. A person's decision is never overwritten by the classifier.
- `scrapeAndRegister` and `syncChapters` store the title. A one-off backfill reads `sources.getChapters` once per
  series for already-registered chapters.
- **Effects of `filler`:**
  - **Story memory as of chapter N** (`narration/memory/context.ts`, `storyMemory.ts`) reads only main chapters
    before N. A side story's events don't leak into the main line, in either direction.
  - **The order gate.** Starting main chapter N is refused while an earlier main chapter has no narration (an
    override exists for a person). Fillers count as satisfied, skipped or not. This is the rule you applied by hand
    to ch64–73.
  - **Ranges** leave fillers out by default.
  - **UI:** a "Side story" badge on the chapter row, and a toggle that writes `kind_source: 'user'`.

Check: `db.check.ts`, covering the memory read skipping a filler, and the gate refusing and allowing.

Size: M.

### K2: `chapterKind`, the filler check (a request kind)

A rule finds the suspects; a model decides only those.

- **Rule (free).** A chapter is a suspect when any of these hold:
  - its title matches `side story | special | extra | bonus | notice | hiatus | announcement | Q&A`;
  - its panel count is under half the series median (ch64–73 had 22–38 panels against about 60);
  - its opening panel is a title card that differs from the series' usual one.
- **Model (suspects only).**
  - Input: the title, the panel counts, the first three panels and the last one (downscaled), the names of the
    previous main chapter's cast, and the series' story so far (one line per chapter).
  - Output: `{kind: 'main' | 'filler', confidence: 'sure' | 'unsure', reason}`.
  - `unsure` goes to the job report as an intervention and defaults to `main`, since narrating a filler is cheaper
    than losing a real chapter.
- **When:** in the series job, after the chapter is pulled and chunked, before castId.

Check: the rule is a pure function in `tools/checks/chapterKind.check.ts`. Then one MCP-answered run over The Mafia
Nanny ch60–76 must mark 64–73 as filler and nothing else.

Size: S–M.

### J1: The series job (durable, restartable)

- A `series_jobs` table:
  - `series_slug`, `from_chapter`, `to_chapter` (null = everything available);
  - `target`: `'chapters' | 'range'`;
  - `state`: `planned | running | paused | done | failed`;
  - `policy` (JSON, J4);
  - timestamps.
- It stores **intent only**. Per-chapter progress is derived from the existing chapter, job and run rows, so there
  is no second copy of state to drift.
- `pipeline/seriesJob.ts` holds a pure `nextStep(job, chapters)`. In order, each chapter goes through:
  1. pull if missing;
  2. chunk;
  3. `chapterKind` when the chapter is a suspect;
  4. skip it if it is filler;
  5. otherwise run it (castId → vision → narration, then the app voices and renders as today).
  After the last chapter, a range render runs if `target = 'range'`. The next chapter starts when the current one's
  model stages are done (`workAhead`), so the agent never starts chapters.
- **Driver:** it reacts to run-complete events, plus a startup resume. `rangeRender` already reclaims a range after a
  quit; this follows the same pattern. One job per series.
- It lives in `pipeline/` because it is orchestration.

Check: `tools/checks/seriesJob.check.ts` drives `nextStep` over a stub series covering missing chapters, a filler, a
failed run, a restart mid-job, and the range at the end.

Size: M–L.

### J2: MCP and UI for the job; the Stop hook follows the job

- **New tools:**
  - `start_series_job {slug, from?, to?, target?, policy?}`. It returns the first request, chained like
    `start_chapter_run`.
  - `get_series_job`, which returns the plan, the current chapter, `waitingOnYou` and the interventions so far.
  - `pause_series_job` and `cancel_series_job`.
- **`stop_check` blocks while the session's series job is `running`.** "No request is waiting yet" is not a reason to
  stop: `next_request` already waits, and `none:true` says to call it again.
- **The Stop hook upgrades itself.** If our own handler is installed but outdated, Connect's state is rewritten in
  place at startup for Claude Code. You already opted in, so there is no Reconnect click. Codex still needs its
  `/hooks` approval.
- **UI:** a "Make the video" action on the series page starts the same job, then waits for an agent or uses the
  fallback (J4).

Size: M.

### J3: The worker pattern (server instructions, no app logic)

- Rewrite the job section of `mcp/prompts.ts`:
  - The coordinator calls `start_series_job`.
  - For each chapter, it spawns 2–3 vision workers (labels `["vision"]`, chapter-scoped, as today) and one
    **chapter worker** for every other kind: `["chapterKind","panelCheck","faceCheck","frameCheck","narrate","tag",
    "castResolve","summary"]`. No label is left without a worker, so no request waits for a coordinator that answers
    nothing.
  - Each worker runs until `done:true` for its chapter and returns one line.
  - The coordinator answers no requests itself. It reads `get_series_job` between chapters, then spawns the next
    chapter's workers.
- Subagents can't spawn subagents, so the coordinator spawns every worker.
- Verified by a live run: three chapters with one `start_series_job` call. The coordinator's context must stay under
  about 30k tokens.
- **Until C4 is built, each chapter still stops at the castId review.** The live test expects that as one
  intervention per chapter. Don't add a "just continue" policy before C2 exists, because that would be an ungated
  skip.

Size: S.

### J4: Policy: what happens when no agent is there

`policy.modelFallback`:

- **`wait`** (the default, and today's behaviour): requests wait forever.
- **`notify`**: a desktop notification when a request has waited over N minutes.
- **`api`** (opt-in, bills your key): when **no MCP caller at all** has called `next_request` or `submit_response`
  for N minutes (default 15), the waiting request is answered by its slot's configured API model.

Why this doesn't bring back what plan 30 removed:

- Plan 30 removed per-request leases, a hold, and an idle timeout that *failed* runs and stalled a Codex worker.
- This fallback never fails a run and never hands a request from one agent to another.
- It acts only when every agent has gone quiet, measured across the whole server, not per request. An agent thinking
  hard on one batch while it or another worker keeps calling is never pre-empted.
- A late MCP answer to a request already answered gets "already answered", not an error.
- Before building: check that the queue entry keeps everything a provider call needs (content parts, schema, slot).

Size: M.

### J5: The job report and output checks

When a chapter's video is done, the app runs model-free checks:

- every clip panel has audio;
- the video length matches the sum of clip lengths;
- no `#N` or bare tag is left in the narration;
- no face is left `unsure`;
- the repeated-name check passed.

The job report lists each chapter's flagged items, and their count is the **interventions per chapter** number. It
shows on the series page and in `get_series_job`.

Size: S.

### C1: Measure where castId is wrong (no model)

You said faces are almost perfect, and in ch80–83 every naming error was caught by vision. So the aim is to remove
the review stop safely, not to build a large verifier. First measure:

- **Store provenance from now on.** Add `panel_faces.auto_name`: the name castId gave, kept when a person retags.
  The app keeps no record of hand edits today, so without this there is no ground truth.
- **Use the existing eval.** `eval:cast-naming` on a copy of `app.db`, replaying reviewed chapters chapter-out,
  gives error rate against `gap` (the top-1/top-2 margin castId already stores). Choose the gap threshold where
  precision is at least 99%. Faces under it are the "uncertain" ones.
- **The other uncertain cases:**
  - the same member twice in one panel;
  - a face in a group the hub scoring marks bimodal;
  - the first appearances of a new group.

Size: S.

### C2: `faceCheck` (a request kind, uncertain faces only)

- Runs at the end of castId, before vision, and only on C1's uncertain faces. Up to about 8 faces go in one request.
- **For each face, the model sees:**
  1. The panel with the face boxed and numbered.
  2. The **previous and next panels**, for continuity: the comparison "with respect to the previous frames" you asked
     for. Same clothes, same scene, the person who was just speaking.
  3. One reference sheet with a row of three gallery faces for each of the top three candidates, labelled A, B and
     C. Reference faces come only from refs the admission rule kept.
- **Answer:** `{face, choice: 'A'|'B'|'C'|'new'|'unsure', reason}`.
  - A, B or C retags through `castFaces`' tag/untag path, which bumps `faceDataChanged()`.
  - `new` untags the face and leaves it to grouping.
  - `unsure` leaves the face as it is and lists it in the job report.
- **A face judged wrong is quarantined from reference admission.** This attacks the 22% poisoned-ref problem at its
  source.

Check: on the C1 set, `faceCheck` answers by an agent must correct at least the errors the threshold catches,
without flipping a correct face. Measured with the eval, before C4 turns anything on.

Size: M.

### C3: Vision's tag disputes, reconciled before narration

- **The vision schema gets an optional field:** `face_disputes: [{panel, tag, says}]`. It fills it when a drawn name
  contradicts the art or the dialogue, which is what vision did unprompted in ch80–83.
- **Ordering matters.** Vision runs on castId's tags, and narration reads vision's facts. So the reconcile step runs
  after the vision fan-out and before narration:
  1. Each dispute becomes a `faceCheck` with the same evidence. Vision's word alone never retags a face.
  2. If the check confirms the change, the face is retagged.
  3. The affected batch is **re-asked once**, because its text may already use the wrong name. That costs one batch,
     not the chapter.

Check: unit-check the reconcile planning (disputes → checks → batches to redo) as a pure function, then do one live
MCP chapter.

Size: M.

### C4: The review stop becomes a gate

- `policy.castReview`:
  - **`gate`** (the series-job default): continue past castId unless C2 left an `unsure` face.
  - **`stop`**: today's behaviour, always stop.
- `REVIEW_AFTER` reads the policy. A chapter run started by hand keeps `stop` unless you change it.

Size: S.

### M1: Story memory corrects itself (a prompt change, as you said)

- The end-of-chapter memory call (`narration/memory/prompt.ts`) also gets each present member's current description
  and notes. It may return:
  - `corrections: [{member, description?, name?, evidence}]`, where `evidence` must quote this chapter's dialogue or
    narration. A correction without evidence is dropped.
  - A name correction (a member known by a title who is now named) renames the member and keeps the old name as an
    alias. It never deletes a name.
- castResolve may propose `canonicalName` for an existing member, under the same evidence rule. That covers "Mr.
  Angelini" becoming Gabriel.
- Both apply through the same repository calls `update_cast_member` uses.

Check: the bake-off harness, MCP-answered. Replay ch70–83's memory calls and check that the corrections are right and
no correct description changes.

Size: S–M.

### M2: One-off clean-up of The Mafia Nanny (no code)

- An agent reads the cast and story memory, and fixes the loose ends with `update_cast_member` and
  `edit_story_memory`.
- It renames the lead to Gabriel, with "Mr. Angelini" kept as an alias.
- Run after M1, so later chapters keep the memory clean.

Size: S.

### B0: Make the chunk and frame evals able to judge

- **Store hand edits as ground truth:**
  - `panels.auto_bbox`: the detector's box, kept when a person moves it;
  - the hand trim, already separate from `auto_trim_bbox`.
- **Update `eval:chunk` for the current panel model.** CLAUDE.md says it still judges best.onnx.
- **Add a "check-corrected vs hand" mode** to both `eval:chunk` and `eval:framing`. Held-out chapters only.

Size: S–M.

### B1: `panelCheck` (every box of the series, on grouped sheets)

**Your call (2026-12-11):** fixed rules can't tell whether a box is right, so every chapter of the series is checked.
There is no "doubtful window" filter. The check uses grouped images, and it ships only if you judge the trial worth
it.

- **Trial tool (deleted 2026-12-13 with B1):** `tools/evals/panel-check.ts`, run as `detect` → `sheets` → agents answer → `report`. It never
  writes the app's data.
- **How much there is to fix.** Re-running the shipped detector on ch74–83 and comparing with your boxes, you made
  13–55 edits per chapter (moved, deleted or added boxes):
  - ch74: 55 and ch75: 34; these were chunked with an older model;
  - ch77–83: 13–30.
- **The sheet:**
  - one chapter slice per column, 3,800 chapter px each, 4 columns side by side, read A→B→C→D;
  - sheets of at most 2,000 px a side (Claude Code's many-image limit);
  - rulers in **chapter pixels**: x on top, and absolute y on the left, counting on across columns. The model reads
    coordinates off the labels, so the provider's resizing doesn't matter, and a panel that runs from column A into B
    takes y1 from A and y2 from B;
  - the detector's boxes drawn numbered;
  - a box whose centre is on the neighbouring sheet is drawn dashed and labelled "(other sheet)".
- **Answer:** for each box `ok | fix (two corners) | drop | merge into #k`, plus `missed` as two corners.
- **The app then** snaps each edge from the model to the nearest gutter or border edge within 48 px, and leaves an
  edge where no gutter is found.
- **Scored** as "hand edits still needed": IoU ≥ 0.95 counts as right, comparing the detector alone vs the detector
  plus the check.
- **In the app** (if you approve): a `panelCheck` request kind (X0) for every sheet of every chapter, applied through
  `panels.updateBboxes`. Corrections are saved as training data for the next panel model.
- **Trial 1 (2026-12-11).** Sonnet agents checked ch77, ch80 and ch82 in two independent runs (A and B). Hand edits
  needed went **from 63 to 88 (A) and 85 (B): worse.**
  - **Most "fix" verdicts hit boxes that were already right:** 17 of 23 (A) and 23 of 29 (B) on ch82.
  - **Corrected corners are rarely exact.** Fixes landed at IoU 0.8–0.9 against your boxes, where 0.95 counts as
    right.
  - **Most "missed" panels were not real:** 0 of 9 on ch77.
  - **The two runs disagree:** on ch80, A fixed 12 boxes and B fixed 1.
  - **The real signal: when a box is badly wrong, the agent sees it.** ch82 #8 went from IoU 0.23 to 0.89, ch77 #11
    from 0.54 to 0.8, ch80 #14 and #17 ended right.

  So the agent can tell good boxes from bad ones, but its coordinates are not precise enough to apply. The next trial
  should test **flag only, then correct with pixels**, and count a fix only when both runs agree.

### V1: Vision image budget, measured three ways (no switch without numbers)

Three arms on the same panels:
- **(a)** today;
- **(b)** a smaller image per panel: Gemini per-image `medium` or `low`, Claude `PANEL_MAX_PX` 512;
- **(c)** 2×3 grouped sheets.

Ground truth that already exists:
- `text_labels`: 906 lines on 693 reviewed panels, scored as dialogue CER;
- `speaker_labels`: 922 bubbles, scored as speaker accuracy;
- you, reading the scene text side by side.

Arms (b) and (c) need an agent run (free) and, for Gemini, a check that OpenRouter passes the per-image resolution
(not found in its docs yet; provider options are the likely route).

Fix the harness risk regardless of the result:
- cap a vision image's long edge at 2,000 px for MCP requests, by folding a taller panel into two side-by-side halves
  instead of shrinking it;
- check how Codex treats MCP images.

Size: M.

Size: M–L.

### B2: `frameCheck` (pick a frame, don't draw one)

- framing.ts already scores candidate crops. For panels where the top two scores are close, or where the winner cuts
  a face or a bubble, send:
  - the panel with candidates A, B and C drawn;
  - D for the full panel.
- **Answer:** `{choice, reason}`, or `none` (flag it for a person). No coordinates.
- Your choices are training data for the frame model, which you said still needs training.

Gate: `eval:framing` (B0 mode) must beat the auto frame alone.

Size: M.

### R1: Ranges default to the whole job (secondary)

- With `target = 'range'`, the job makes one range: every main chapter in the job, intro and outro on, rendered after
  the last chapter's video.
- **The thumbnail bills your OpenRouter key**, so it runs only with `policy.thumbnail: true`.
- A person can change the range before the render. Nothing renders twice.

Size: S.

## Order

| Order | Stages | Why first |
|---|---|---|
| 1 | L1, L2, L3 | You hit it today; it breaks every long run |
| 2 | T1, X0 | Small. Every later live test uses the tools, and every check needs X0's wiring |
| 3 | K1, K2 | The series job needs to know what to skip |
| 4 | J1–J5 | The autonomy itself. Until C4, each chapter still stops once at castId |
| 5 | C1–C4 | Removes the last stop; C1 measures before anything changes (C1 can run any time) |
| 6 | M1, M2 | Quality of later chapters' memory |
| 7 | B0–B2, V1 | Needs evals first; your remaining manual edits. B1 is being trialled now |
| 8 | R1 | Secondary, by your call |

Desktop stages run one at a time (shared `package.json`, schema and dev app). L2 is apps/api, so it can run beside
the desktop stages; you deploy it.

## Decisions for you

- **L2's window:** 300 s (my pick) or another value.
- **J4's default:** `wait` (my pick; nothing bills you unless you choose it) or `api`.
- **K2's tie-break:** an `unsure` chapter defaults to `main` (my pick) or to skip.
