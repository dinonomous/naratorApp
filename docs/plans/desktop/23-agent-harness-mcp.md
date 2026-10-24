# 23 — Agent harness over MCP: Claude Code / Codex as the app's model

**Status:** built 2026-10-23 (stages 2-5), uncommitted. Verified against the dev app with a raw MCP client: auth 401,
Host/Origin 403, 37 tools + 5 prompts, every read tool on real data, images in order, and generate_outro end to end
through the queue (reject-then-fix, usage row `agent:claude-code/<model>`). Not yet tried from a real Claude Code /
Codex session (spends the user's limits), and the packaged-app boot is unchecked.

**Tested 2026-10-24** on a sandbox copy of the app (own userData and HOME, so nothing touched the real library or
harness configs): ~130 scripted checks over every tool, prompt and Settings route, all passing after the fixes below.
- Full chapter flow (lore-olympus ch2, 31 panels) answered by hand as the harness: 5 vision batches with images, 2
  narrate + 2 tag, castResolve, summary; then local TTS and video. 11 agent calls in the ledger at $0, 308 s.
- Real Claude Code (`claude -p`, Haiku): read state; ran `/mcp__narrator__make_outro` end to end in a subagent; and
  accepted a 1.17 MB tool result with 7 panel images (stage 1's open question, answered for Claude Code).
- Real Codex: authenticates and completes the MCP handshake, but the installed CLI (0.118.0) is too old for the
  account's models, so no tool call was made. Upgrade the Codex CLI before testing it.
- Live: the 5-minute idle timeout, Stop with leased requests, a declined batch retried by vision, a declined narrate
  failing narration cleanly, switching the server off with a request waiting.
- Fixed by the tests: (1) a rejected answer said "it was empty" when one item was missing; (2) `mcp.setEnabled(false)`
  and the existing `account.setTelemetry(false)` never worked, because electron-trpc 0.7.1 drops a falsy top-level input
  (both now take an object); (3) Codex sends no User-Agent, so Connect now adds an `X-Narrator-Client` header.
- Known, left as is: while 47123 is taken, the fallback port changes on every restart (renew, off/on); Settings says to
  reconnect.

**As built, where it differs from the plan below:**
- The SDK serves each request statelessly (`createMcpHandler`, legacy clients included), so there are no MCP sessions:
  any connected harness may answer any request, and "contact" for the idle clock is any authenticated request.
  The harness name comes from the User-Agent.
- One file per concern instead of the Part E list: `main/mcp/{server,tool,errors,content,prompts,connect,router}.ts`,
  `tools/{state,queue,actions}.ts`; no `contract.ts` snapshot (the tool list lives in the tool files).
- `rerun_chapter` is `start_chapter_run` with `fromStage`. `hold_run` takes only `minutes` (one global hold).
- `answer_tags` is a background task (it rewrites the summary, a model call that comes back to the harness).
- Not built: the "waiting for <harness>" progress message; the one-generate-per-range lock for the app's own buttons
  (the MCP tools have it); Claude Desktop (stage 6).
- Codex: `codex mcp add` takes a token only from an env var, so Connect writes `http_headers` into the server's block
  of `~/.codex/config.toml` (verified with `codex mcp get`).
- The app's own narration edit now refuses during a run (`setNarrationEditGate`, wired in main.ts).

## What the user asked for (revised 2026-10-23)

- **The app does not change.** Every button inside the app keeps calling the models chosen in Settings, exactly
  as today. Nothing is added to the model picker, and no button says "copy this into your harness".
- **MCP is a door that is opened, not a mode that is chosen.** With it enabled, a connected harness (Claude Code,
  Codex, …) can read the app's state and run the pipeline from the user's chat. Settings only shows whether a
  harness is connected.
- **Work the harness starts runs on the harness's model.** Every model call in a run the harness started goes
  back to that harness, so it counts against the harness's subscription limits instead of API tokens. The run
  still goes through the app's full flow (same graphs, same checks, same DB writes, same jobs rows), so the app
  and the harness never get out of sync.
- **One mechanism for every harness; no terminal** (Connect runs the harness's own `mcp add` for the user).
- **In scope:** vision, narration (narrate and the tag/mapping pass), cast resolve and story memory, the intro
  graph, the outro, and the thumbnail graph's text and vision steps. **Out of scope:** the thumbnail image model
  itself (it stays on OpenRouter) and TTS, which a harness cannot produce.
- The harness reads state first (series, settings, chapters, stage status, what is running) so it never piles
  work onto a busy app.

## The idea in one paragraph

Every model call in scope already goes through **one class**, `LLMService`
(`main/shared/llm/llmService.ts`), using **four methods**: `generate`, `generateParsed`,
`generateWithContent` and `generateParsedWithContent`. There are 14 call sites (table below). **Who started
the work decides where its model calls go.** An MCP action tool starts the run inside an `agentScope`
(an `AsyncLocalStorage`, the same mechanism `withUsageScope` already uses to tag every call of a run with its
chapter). An `LLMService` built inside that scope does not call an HTTP API: each call becomes a **request in an
in-memory queue** that the pipeline awaits like a network call. The harness pulls it (`next_request`), its model
does the work, and it hands the answer back (`submit_response`). The app validates the answer with **the same
zod schema and the same `accept` check** the API path uses; a bad answer goes back with the errors so the
harness can fix it. Outside that scope (every app button) nothing changes.

So every graph, retry, fan-out, review stop and DB write stays in the app. The harness only takes the model's
place; it never writes rows directly. That keeps the user's earlier rule ("fixed graphs, not tool-calling
agents", plan 22).

```
 App (Electron main)                                          Harness (Claude Code / Codex / …)
 ───────────────────                                          ─────────────────────────────────
 app button ─► run ─► LLMService ─► OpenRouter/Gemini/Sarvam   (unchanged)

 start_chapter_run ─► run inside agentScope                ◄── start_chapter_run (MCP tool)
                          └► LLMService ─► agentQueue      ◄── next_request
                                 ▲ awaits    │
                                 └ validated ◄┴─────────────── submit_response(id, output)
 state tools (read) ◄──────────────────────────────────────── list_series, get_chapter_status, …
```

### The user's flow

1. Settings → Agents: turn on *Allow agents to connect*, press **Connect** next to Claude Code (or Codex). The
   row now reads *Connected*.
2. In Claude Code the user chats: "narrate chapter 37 of my-series" (or `/mcp__narrator__narrate_chapter`).
3. The harness checks `get_chapter_status`, calls `start_chapter_run`, then answers `next_request` until the
   run has nothing left to ask. The app's chapter page shows the run live, like any run: the same progress bar
   and stage strip, because it is the same run.
4. When the run reaches TTS and video (local, no model), the harness has nothing to answer; it polls
   `get_chapter_status` until done and reports back.

### Push-back the user asked for (and how the plan answers it)

| Concern | Answer in this plan |
|---|---|
| **A harness-started run whose chat is closed would sit at "vision 3/40" with no reason shown.** | The waiting stage reports it through the progress *message* the run strip already prints ("waiting for Claude Code"), the same field that today says "queued — another chapter is in vision". No new button or component. After `AGENT_IDLE_TIMEOUT` the stage fails like a dead API, and the user's next Run (app button) resumes it on the app's own models. |
| **Mixed models in one chapter** after such a resume. | Accepted: the rows are valid either way, and `llm_calls` records which calls came from the harness. |
| **The harness's context fills up.** One chapter is ~10 vision batches of 8 images plus ~10 narration prompts of ~20k tokens. Answered in one conversation, the harness hits its context limit and starts compacting partway through a chapter. | The `next_request` description and the server instructions tell the harness to answer **each request in a fresh subagent** where it has them (Claude Code's Task tool). Stage 1 measures whether Codex can do the same; if not, Codex users get a smaller per-request batch. |
| **The harness's own system prompt colours the prose.** A coding agent writing narration is not a bare model. | Accepted and measurable: stage 3 compares one chapter against the API-written baseline before anything ships. |
| **Subscription limits burn fast.** A chapter is ~25 large requests. | Stated in the tool description; `fail_request` lets the harness stop cleanly when its limit hits. |

## Research: what MCP already offers, and why the plan does not use it (2026-10-23)

| MCP feature | What it would give | Why not |
|---|---|---|
| **Sampling** (`sampling/createMessage`: the server asks the client's model for a completion) | Exactly this: the app's pipeline could call the harness's model directly, with no queue and no loop. | Claude Code does not support it ([anthropics/claude-code#1785](https://github.com/anthropics/claude-code/issues/1785)), only 2 of 24 verified clients do, and the 2026-07-28 spec **deprecates** it (SEP-2577) ([overview](https://www.developersdigest.tech/blog/mcp-client-features-explained-2026)). Codex supports it ([Codex MCP client](https://glama.ai/mcp/clients/codex)). The queue is the portable version of sampling. If Claude Code ever adds it, `agentQueue` is the one place to swap. |
| **Tasks** (a tool returns a handle; the client fetches the result later) | Long runs without the client timing out. | An extension since 2026-07-28, but Claude Code does not support it yet, and it is one of the clients that kills tool calls lasting minutes ([feature request](https://claudeissues.com/issue/102347-feature-support-the-mcp-tasks-extension-io-modelcontextprotocol-tasks-spec-2026), [WorkOS](https://workos.com/blog/mcp-async-tasks-ai-agent-workflows)). Hence every action tool returns at once and `next_request` long-polls ≤50 s. |
| **Elicitation** (the server asks the user a structured question mid-call) | Name-tag questions could pop up in the harness. | Codex supports it ([Codex elicitations](https://codex.danielvaughan.com/2026/04/10/mcp-elicitation-codex-cli/)); Claude Code support unverified. v1 uses the plain `answer_tags` tool instead; revisit later. |
| **Server instructions** | Text the client puts in the model's context on connect. | Used: they carry the "answer each request in a subagent, never invent rows" rules, so a plain chat request works without a slash command. |

## Part A — the model-call surface: every call that becomes a request

These are all 14 `LLMService` call sites in scope, read from the code on 2026-10-23. "Accept" is the extra
check the app runs after the schema. Every row runs unchanged inside `agentScope`; only where the answer comes
from changes.

| # | Label (request `label`) | Slot | Method | What the request carries | Expected output | Accept / post-check | On failure today |
|---|---|---|---|---|---|---|---|
| 1 | `vision` | vision | `generateParsedWithContent` | `PANEL_VISION_SYSTEM`, the batch preamble, then for each panel a label followed by its image (`--- Panel N (WxHpx) ---`), plus an optional **CONTEXT** image (the previous batch's last panel). Face tags (names / `#N`) are drawn on the images. Batches of `PANEL_VISION_BATCH_SIZE`, `VISION_CONCURRENCY` at once (`features/vision/vision.ts`, `panelVision.ts`) | `{ panels: [{ panel_id, character_dialogue, scene, continuity, environment, is_meaningful, skip_reason }] }` | every expected `panel_id` is present | the batch is held and retried once after the fan-out; more than 25% of panels failing fails the stage |
| 2 | `narrate` | narrate | `generate` | the full narration prompt for one batch: story memory, character cards, series context, cast, continuity hint, prior panels, personality mode and person, language (`prompts/narration.ts buildNarrationPrompt`) | plain prose | `dropRepeatedOpening` | batch lost → the stage stops, nothing is saved |
| 3 | `tag` (narration mapping) | general | `generateParsed` | narrate's prose cut into numbered segments, plus the batch's panel facts and the open hooks (`buildTagPrompt`) | `{ chunks: [{ panel_id, from, to, emotion ∈ EMOTIONS, intensity, open_hook, resolved_hook }] }` (min 1) | unknown ids dropped; ranges clamped disjoint and gaps covered (`graph.ts`) | batch lost → the stage stops |
| 4 | `castResolve` | general (thinking forced off) | `generateParsed` | `RESOLVE_GROUPS_SYSTEM` plus the chapter state JSON: known cast, unresolved groups and tags, and per-panel narration, scene and dialogue (`enrollment/resolveGroups.ts`) | `{ decisions: [{ tag, action: name\|ignore\|ask, name, candidates[], evidence }] }` | `reconcileDecisions`; a missing tag counts as ignore | warns; never fails the stage |
| 5 | `summary` | general | `generate` | "Summarize this manga chapter in 3-5 sentences" plus the rendered chapter lines (`storyMemory.finalizeChapter`) | plain text | — | warns; non-fatal |
| 6 | `summary` (fold) | general | `generate` | `buildCompressionPrompt(totalSummary, foldedChapter)` | plain text | — | warns; non-fatal |
| 7 | `outro` | general | `generateParsed` | `buildOutroPrompt` (closing line, previous ranges, the creator's direction, language) | `{ text }` | — | the tRPC mutation throws |
| 8 | `intro` pickScene | general | `generateParsed` | `buildScenePickPrompt`: the brief, the overview, and every panel's narration, dialogue and scene in the narrowed span | `{ chapterMoments[], scene, question, chapter, fromPanel, toPanel, context }` | the chapter is in the span and has the panel | throws |
| 9 | `intro` write | general | `generateParsed` | `buildWritePrompt`: the brief, the pick, the scene panels uncapped, earlier panels | `{ hook: Line[], ask, pivot, recap: Line[] }`, where `Line = { panel: "ch:idx", line, emotion, intensity }` | `writeAccept`, then `normalizeScript` (check node) | throws |
| 10 | `intro` revise | general | `generateParsed` | `buildRevisePrompt(writePrompt, output, problems)` | same as #9 | same as #9 | runs once; the last output wins |
| 11 | `thumbnail:hook` shortlist | general | `generateParsed` | `buildShortlistPrompt` (chapter summaries in windows). Also used by the intro's `scope` node through `narrowRange` | `{ picks: [{ chapter, moment }] }` | `picks.length > 0` | throws |
| 12 | `thumbnail:hook` pick | general | `generateParsed` | `buildHookPickPrompt(digest, userPrompt)` | `HookPickSchema`: `{ chapterPeaks[], hook, beats[], panelRefs[], reason, … }` | `hook` is not empty | throws |
| 13 | `thumbnail:prompt` | vision | `generateWithContent` | `buildImagePromptInstructions` plus the reference panel images | plain text (the image prompt) | code fences stripped; empty → throws | throws |
| 14 | `thumbnail:review` | vision | `generateParsedWithContent` | `buildReviewPrompt` plus the reference images **and the rendered thumbnail** | `ReviewSchema`: `{ score, issues: [{ kind, severity, where, fix }] }` | — | review skipped; the image is kept |

**Not requests (stay where they are):** the thumbnail `render` and `fix` nodes (the OpenRouter image model,
`openrouterImage.ts`, a raw fetch rather than `LLMService`), all TTS engines, and every local ONNX model (panels,
faces, CLIP, OCR, LaMa, Kokoro).

**What agent mode ignores:** `temperature`, `topP`, `topK` and `thinking`. A harness exposes none of them.
Narrate's per-personality sampling is therefore lost in harness runs, and the voice has to come from the prompt
alone. Each request carries the sampling as an informational `hints` field.

### The request object (what `next_request` returns)

```ts
interface AgentRequest {
  id: string                       // uuid
  label: string                    // 'vision' | 'narrate' | 'tag' | 'castResolve' | 'summary' | 'outro' | 'intro' | 'thumbnail:hook' | 'thumbnail:prompt' | 'thumbnail:review'
  slot: 'vision' | 'general' | 'narrate'
  scope: { seriesSlug?: string; chapterNumber?: number; stage?: string }   // from withUsageScope
  output: { kind: 'text' } | { kind: 'json'; schema: JSONSchema }           // zod → JSON Schema (zod 4.4.3 is installed: `z.toJSONSchema`)
  hints?: { temperature?: number; thinking?: string }                       // informational only
  attempt: number                  // 1-based; > 1 after a rejected submit
  createdAt: number
}
```

The MCP tool result is that object as a text block, **followed by the prompt itself as MCP content**. Each
`{type:'text'}` part stays text, and each `image_url` data URL becomes an MCP
`{ type: 'image', data, mimeType }` block, **in the same order**. The order matters: vision depends on each
image sitting right after its label (`buildBatchParts`).

## Part B — the MCP tools

All of these live in `main/mcp/` (layout in Part E). Each tool calls the tRPC procedure the renderer calls,
through `appRouter.createCaller({})`, so it gets the same zod checks, guards and audit log line; a few read
tools compose two or three procedures into one compact answer. Outputs are compact on purpose: no media URLs,
paths or fields a harness cannot use.

### B1. Queue tools (the model surface)

| Tool | Input | Output | Notes |
|---|---|---|---|
| `hold_run` | `{ runId, minutes: number (≤ 60) }` | `{ until }` | Stops the 5-minute idle clock while the user and the harness talk. |
| `next_request` | `{ waitSeconds?: number (0-50, default 25), labels?: string[] }` | an `AgentRequest` plus its content parts, **or** `{ none: true, activeRuns: RunSummary[], hint }` | Long-polls up to `waitSeconds`. The request is **leased** to this caller for `LEASE_SECONDS` (default 600); an unanswered lease goes back on the queue. `labels` lets a harness take only, say, `narrate` requests (for example, to route them to a stronger model or subagent). |
| `submit_response` | `{ id: string, output: string \| object, model?: string }` | `{ accepted: true }` or `{ accepted: false, errors: string[], attemptsLeft: number }` | Runs the schema plus `accept`. A rejection re-leases the request to the same caller, up to `config.structuredValidationAttempts`; after that the awaiting call throws, like a model that never matched its schema. `model` is the harness model name, recorded in the usage ledger. |
| `fail_request` | `{ id: string, reason: string }` | `{ ok: true }` | The harness declines (refusal, too large, its quota is gone). The awaiting call throws `reason`, and the graph handles it as it would any model failure (rows 1-14 above). |
| `list_requests` | `{}` | `[{ id, label, slot, scope, attempt, leased: boolean, ageSeconds }]` | Shows what is waiting, with no content. |

### B2. State tools (read-only, safe to call any time)

| Tool | Input | Output | Source in the code |
|---|---|---|---|
| `get_app_status` | `{}` | `{ appVersion, signedIn, modelsReady, activeRuns: (RunSummary & {startedBy: 'app'\|'agent'})[], pendingRequests: number, busy: boolean }` | account session, `models/store`, settings, `jobRunner.listActiveRuns`, the queue |
| `get_settings` | `{}` | `{ models: Record<slot, {provider, model, thinking} \| null>, keys: Record<provider, {set: boolean}>, narrationLanguage, ttsProvider, watermark: {enabled} }` | `settingsForUi()` with `last4` dropped. Never a key. |
| `list_series` | `{}` | `[{ slug, title, genre, narratorMode, narrationPerson, removeText, chapterCount, chaptersWithVideo, chaptersNeedingYou }]` | `series.list` plus `stagesForSeries` |
| `get_series` | `{ slug }` | `{ slug, title, genre, defaultTone, userHints, narratorMode, narrationPerson, removeText, thumbnailPrompt, voiceProfile: {voice, speed} , story: { totalSummary, foldedThroughChapter, openHooks[] } }` | `seriesRepo.getSeries`, `storyState`, `tts/voiceSettings` |
| `list_chapters` | `{ slug }` | `[{ id, chapterNumber, panelCount, stages: Record<ChapterStage, status>, nextStage: Stage \| null, openQuestions: number, hasVideo, running: boolean }]` | `chapters.list`, `stagesForSeries`, `chapterTags.countQuestions`, the active runs |
| `get_chapter_status` | `{ slug, chapterNumber }` | `{ id, stages: [{stage, status, startedAt, finishedAt, error}], nextStage, pausedFor: 'castId-review' \| 'name-questions' \| null, activeRun: RunSummary \| null }` | `pipeline.status`, `computeStartIndex` (exported for this), `REVIEW_AFTER`, the tag questions |
| `get_chapter_content` | `{ chapterId, panels?: {from, to}, include?: ('vision'\|'narration'\|'faces')[], images?: boolean }` | `[{ panelIndex, textOnly, faces: string[], vision?: {scene, dialogue, continuity, environment, meaningful, failed}, narration?: {text, emotion} }]`, plus panel images when `images` (capped at 12 per call) | `panelsRepo`, `visionResults`, `narrationResults`, `panelFaces`, `panelCropRaw` |
| `list_chapter_tags` | `{ chapterId }` | `[{ tag, description, status, name, candidates[], evidence, appearances: [{panelIndex, line}] }]` | `chapterTags.list` without image URLs |
| `list_cast` | `{ slug }` | `[{ id, name, aliases[], description, referenceCount }]` | `characters.list` |
| `list_ranges` | `{ slug }` | `[{ id, label, chapterNumbers[], status, introEnabled, hasIntroScript, outroText, hasThumbnail, hasVideo }]` | `chapterRanges.list` |
| `list_recent_jobs` | `{ limit?: number (≤100), slug?: string }` | `[{ type, chapterNumber, status, error, startedAt, finishedAt }]` | `jobs.listRecent` |
| `get_task` | `{ taskId }` | `{ status: 'running'\|'done'\|'failed', result?, error? }` | the background-task map (B3) |

`RunSummary = { runId, seriesSlug, chapterNumber, stage, status, current, total, message }` (from `RunStatus`).

### B3. Action tools (they start work and never block on it)

Every action runs its work **inside `agentScope`**, so its model calls come back to the harness.

**The trap these must avoid:** the harness that calls `generate_intro` is the same harness that must answer
the intro's model requests. If the tool waited for the intro, the harness would wait on itself forever (and
Claude Code times out long tool calls anyway). So every action **returns at once** with an id. The harness then
drains `next_request` and checks the result with `get_task` / `get_chapter_status`.

| Tool | Input | Output | Wraps | Guards |
|---|---|---|---|---|
| `start_chapter_run` | `{ slug, chapterNumber, fromStage?: Stage }` | `{ runId }` | `pipeline.run` | Refuses when the chapter already has an active run. Same gates as the button: `requireSignedIn`, `requireModelsReady`. **Never** `chunk` (re-chunking deletes hand-corrected boxes). |
| `cancel_run` | `{ runId }` | `{ cancelled }` | `pipeline.cancel` | Cancels the run; its pending requests are rejected. |
| `answer_tags` | `{ chapterId, answers: [{tag, name \| null}] }` | `{ ok: true }` | `chapterTags.answer` | Refused during an active run (existing rule). |
| `generate_outro` | `{ rangeId, direction? }` | `{ taskId }` | `chapterRanges.generateOutro` | |
| `generate_intro` | `{ rangeId, style?, ask?, direction? }` | `{ taskId }` | `chapterRanges.generateIntro` | |
| `generate_thumbnail` | `{ rangeId \| seriesSlug, label?, userPrompt? }` | `{ taskId }` | `chapterRanges.generateThumbnail` / `thumbnail.generate` | The hook, prompt and review steps go to the harness; the **image model stays OpenRouter and is paid**. The tool description says so, and it is refused while the OpenRouter key is unset. |

**Left out on purpose:** chapter/series/range delete, re-chunk, panel box and frame edits (visual work, better
done in the app), API keys and model settings, music, watermark, file import. Editing tools are in B5.

### B4. MCP prompts (these become slash commands)

Claude Code shows an MCP server's prompts as `/mcp__narrator__<name>`. Each prompt is short instruction text
the app owns, so the app controls how the harness drives it.

| Prompt | Args | What it tells the harness to do |
|---|---|---|
| `work` | `labels?` | Pick up where a closed chat left off: loop `next_request` → answer (in a subagent) → `submit_response`, fixing and resubmitting on errors, until `none` comes back with no agent-started runs active. |
| `status` | `slug?` | Call `get_app_status` and `list_series` / `list_chapters`, then summarise what is done, running and waiting on a person. |
| `narrate_chapter` | `slug, chapterNumber, fromStage?` | Check `get_chapter_status` first (refuse if it is running or paused for review), then `start_chapter_run`, then run the `work` loop. |
| `make_intro` / `make_outro` | `rangeId, direction?` | Start the action, then run the `work` loop until `get_task` is done, then show the result. |


### B5. Control: view, edit and change things midway

The user asked whether the harness can do more than run things: view, analyse, edit, and change something
partway through so the change takes effect. It can, under one rule:

> **Every edit tool calls the same procedure the app's own editor calls.** So an edit from the harness is
> exactly as if the user had made it in the app: same checks, same re-render, same "video needs redoing" job.
> No new kind of edit, and nothing the app cannot show afterwards.

#### When a change takes effect (read from the code, 2026-10-23)

A setting is read at a definite moment. An edit takes effect from the next point that reads it:

| Change | Read when | So, midway through a run |
|---|---|---|
| Story memory (summary, open threads) | **each narration batch** (`getNarrationContext`) | takes effect from the next batch |
| Cast names, aliases, descriptions | **each narration batch** (`listCastMembersOnPanels`) | from the next batch |
| Narrator mode, person, genre, tone, hints | the **start of the narration stage** | during vision: yes. Mid-narration: from the next run of narration |
| Face names (castId groups) | the **start of the vision stage** (labels drawn on the images) | before vision: yes. After: re-run from vision |
| Voice profile | **voicing time**; a changed profile marks old audio stale | before TTS: yes. After: the next video render re-voices |
| Text removal on/off | **each stage boundary** (`stageEnabled` is checked per stage) | yes, before `clean` starts |
| One panel's narration text | — (it is the output) | refused while the chapter's run is in narration, tts or video (see guard below); otherwise re-voices that panel and queues video |
| Intro script lines, outro text | at render | yes, until the range renders |

**Only in harness runs:** the harness *is* the model, so "make the narration darker from here", "keep the
vision descriptions shorter", or "show me each batch before you send it" take effect on the **very next
request**, with nothing to build. The user can review or rewrite any answer in the chat before
`submit_response`.

#### The edit tools

| Tool | Input | Wraps (the app's own editor) | Guard |
|---|---|---|---|
| `update_series` | `{ slug, title?, genre?, defaultTone?, userHints?, narratorMode?, narrationPerson?, removeText?, thumbnailPrompt? }` | `series.update` | none (read at stage start) |
| `edit_story_memory` | `{ slug, totalSummary?, openHooks?, dropRecentLines?: boolean }` | `series.story.put` (merged onto the current state, as the app does) | none |
| `set_voice_profile` | `{ slug, profile \| null }` | `tts.setSeriesProfile` | none |
| `edit_panel_narration` | `{ slug, chapterNumber, panelIndex, text }` | `narration.refreshPanel` (re-voices the panel, marks video pending) | refused while that chapter's run is in narration, tts or video |
| `list_face_groups` | `{ chapterId, images?: boolean }` | `characters.groups.list` (+ face crops as images, capped) | read |
| `name_face_group` / `ignore_face_group` / `reopen_face_group` | `{ groupId, name? \| castMemberId? }` | `characters.groups.name` / `.ignore` / `.reopen` | refused while that chapter's run is in vision or later |
| `update_cast_member` | `{ id, name?, aliases?, description? }` | `characters.update` | none (read per batch) |
| `merge_cast_members` | `{ slug, winnerId, loserId, confirm: true }` | `characters.merge` | not undoable: needs `confirm` |
| `answer_tags` | (B3) | `chapterTags.answer` | refused during a run (existing rule) |
| `rerun_chapter` | `{ slug, chapterNumber, fromStage }` | `pipeline.run` with `fromStage` | the existing one-run-per-chapter rule |
| `create_range` / `update_range` | `{ slug, chapterIds, label? }` / `{ id, label?, outroText?, introEnabled?, introStyle?, introAsk?, introBeats? }` | `chapterRanges.create` / `.update` (`normalizeScript` refuses bad lines with the reason) | none |
| `render_range` | `{ id }` → `{ taskId }` | `chapterRanges.render` (ffmpeg only, no model) | non-blocking like B3 |

Analysis needs no extra tools beyond B2: `get_chapter_content` (with images), `list_recent_jobs` (errors), and
one more read tool, `get_usage { days }` → `usage.summary`, so the harness can say what a run cost on the API side.

**The new guard.** Today only `chapterTags.answer` and `pipeline.reset` refuse to run during an active run. The
app's own `narration.refreshPanel` does not, so an edit made while narration is running is silently overwritten
when the stage writes the chapter (`replaceChapterNarration`). The plan adds one shared check,
`refuseIfChapterBusy(chapterId, stages)`, used by the edit tools **and** by the app's own procedures that write
the same rows. That fixes the app as well, and it is the only change to existing app behaviour.

## Part C — connecting with no terminal

### Transport

- An MCP **Streamable HTTP** server inside main, on `127.0.0.1` only, default port `47123` (it falls back to a
  free port if that one is taken, and the UI then says "Reconnect needed").
- The **bearer token** is generated once and stored in `app_settings` through `safeStorage` (like the API keys),
  so it survives restarts and a connected harness keeps working.
- **The `Origin` header is checked** (the MCP spec requires this against DNS rebinding), and a missing or bad
  token gets 401.
- The server is **off by default**. Settings → Agents → *Allow agents to connect* turns it on.
- Only work started through MCP reaches the queue, so with no harness connected the app behaves exactly as
  today.
- SDK and hardening: see Part E.

### The Connect buttons (Settings → Agents)

The app looks for each harness and offers one button per harness found. The button runs the harness's own CLI
through `execFile` (no shell), so the user never types anything:

| Harness | Detected by | Connect runs | Disconnect runs |
|---|---|---|---|
| Claude Code | `claude` on PATH | `claude mcp add --scope user --transport http narrator http://127.0.0.1:<port>/mcp --header "Authorization: Bearer <token>"` | `claude mcp remove --scope user narrator` |
| Codex | `codex` on PATH | `codex mcp add narrator --url http://127.0.0.1:<port>/mcp` with the token, if the CLI takes it; otherwise the `[mcp_servers.narrator]` block written into `~/.codex/config.toml` (**verify in stage 1**) | the matching remove |
| Claude Desktop | its config dir exists | **Later (phase 2):** a bundled `.mcpb` Desktop Extension (stdio bridge, run on Claude Desktop's own Node) opened with `shell.openPath` | uninstalled in Claude Desktop |

Afterwards the row shows **Connected** and the last time the harness called in. That is all Settings shows.
The token ends up in plain text in the harness's own user config (`~/.claude.json`), which is readable only by
the same OS user. That is the standard for local MCP servers. The UI says so in one line.

## Part D — what changes inside the app

| Where | Change |
|---|---|
| `shared/settings/*` | **No change.** The model picker and keys stay as they are. |
| `shared/llm/agentScope.ts` (new, electron-free) | `withAgentScope(source: 'claude-code'\|'codex'\|…, fn)` and `currentAgent()`, an `AsyncLocalStorage` exactly like `usageTracker`'s `scopeStore`. A run started inside it keeps it across every `await` of every stage. |
| `shared/llm/agentQueue.ts` (new, electron-free) | The queue: `enqueue(req, parts, validate) → Promise<string \| T>`, `lease(labels, wait)`, `submit(id, output)`, `fail(id, reason)`, lease expiry, and rejection on the caller's `AbortSignal` (Stop). Pure, pinned by `tools/checks/agentQueue.check.ts`. |
| `shared/llm/llmService.ts` | In the constructor, `currentAgent()` set → no LangChain model, no key read (so no paid-call gate). Each of the four methods enqueues instead: `generate*` → `{kind:'text'}`, `generateParsed*` → `{kind:'json', schema}` with a validator that runs the zod parse plus `options.accept`. The retry, cooldown, thinking ladder and schema fallback are skipped; the queue's resubmit loop replaces them. Outside the scope, nothing changes. |
| `shared/llm/usageTracker.ts` | Each accepted request writes an `llm_calls` row: provider `agent`, the model name the harness reported, token counts null, cost 0, and duration = time from lease to submit. The Usage page then shows agent work separately. |
| `main/mcp/` (new) | The MCP server. See Part E for the layout and why it sits beside `trpc/` rather than in `features/`. |
| `pipeline/runStages.ts` | Export `computeStartIndex` (`nextStage` in B2 needs it). No behaviour change. |
| `pipeline/jobRunner.ts` | `startChapterRun` takes an optional `agent` and starts the run inside `withAgentScope`. `RunStatus` gains `startedBy`. While a stage awaits the queue, the existing progress `message` reads "waiting for <harness>". |
| `main.ts` | Starts the agent server when it is enabled. On quit, rejects pending requests. |
| Renderer | **Only** a Settings → **Agents** panel: the toggle and one row per harness (Connected / Connect / Disconnect, last seen). Nothing else in the app changes; harness runs show up in the existing run strip and Activity feed because they are ordinary runs. Light and dark screenshots before reporting. |

### Failure behaviour

| Situation | Behaviour |
|---|---|
| The harness goes quiet: **no contact from the harness that owns the run for 5 min** (`AGENT_IDLE_TIMEOUT`, the user's choice) | The waiting call throws "Claude Code stopped answering." The stage fails as it would on a dead API. The next run resumes there, from the harness or from an app button on the app's own models. *Contact* means **any** tool call from that harness, not only `next_request`, so a user analysing the chapter with the harness mid-run does not trip it. |
| The harness disconnects mid-lease | The lease expires and the request goes back on the queue. A late `submit_response` for an expired lease is refused. |
| Stop pressed in the app | Pending and leased requests reject with `cancelled`. `submit_response` then answers `{accepted:false, errors:['cancelled']}`. |
| The harness's subscription limit runs out | The harness calls `fail_request`, or simply stops, which leads to the idle timeout. Either way it is the normal model-failure path. |
| Several requests at once (vision fan-out; narrate N+1 alongside tag N) | All are queued. `next_request` hands them out one at a time. A harness that can run subagents (Claude Code) may take several in parallel; each lease is independent. |

### Edge cases (with the 5-minute timeout)

| Case | Behaviour |
|---|---|
| The user talks with the harness for longer than 5 min mid-run, with no tool calls | The run would fail. `hold_run { runId, minutes ≤ 60 }` stops the clock, and the server instructions tell the harness to call it before a long discussion. Without it the failure is cheap: the run resumes at the stage it stopped in. |
| **Claude Code asks the user to approve each tool call**, and nobody is at the keyboard | The 5 minutes run out at the first approval prompt. The Connect step offers to add `mcp__narrator__*` to Claude Code's allowed tools (it asks the user first: that changes the harness's own settings). Codex has an equivalent approval setting; stage 1 finds it. |
| A long answer: one request takes the harness more than 5 min (a big vision batch in a slow subagent) | The lease (10 min) covers it: a leased request is not idle. A lease that runs out puts the request back on the queue for 5 more minutes. |
| Two harnesses connected (Claude Code and Codex) | A request belongs to the harness that started its run (by MCP session), so Codex never answers Claude Code's run. If the owner is gone, `work` from the other harness adopts the run's requests explicitly. |
| The app is quit or restarts mid-run | The run dies, as any run does today. The queue is in memory: `submit_response` answers "unknown request", and `next_request` returns `none` with the hint "the run was lost; check get_chapter_status". |
| The user presses Stop in the app on a harness run | Pending and leased requests reject with `cancelled`; the harness is told on its next call. |
| The user presses Run in the app on a chapter the harness is running | Refused, as today (one run per chapter). |
| An app run and a harness run on two chapters of the same series | Vision and narration take turns per series (`stageQueue`), as today. The harness's request waits, and the progress message says so. |
| The run stops for review (after castId, or a name-tag question after narration) | `get_chapter_status.pausedFor` says which. The harness shows the user the faces or questions (`list_face_groups` with images, `list_chapter_tags`), applies the answers (`name_face_group`, `answer_tags`), then `rerun_chapter`. Or the user does it in the app. |
| A harness answer passes the schema but is wrong (bad narration) | Nothing stops it, the same as with an API model. The user can read it (`get_chapter_content`), fix one panel (`edit_panel_narration`), or rerun narration. |
| The harness submits for a request that is not its own, or is expired | Refused with the reason. |
| `generate_intro` from the harness while the app is generating the same range's intro | The second one is refused: one generate per range at a time (a small lock in the action tools; the app's own button gets the same lock). |
| A request is larger than the harness accepts (MCP output cap) | Stage 1 measures the cap. A vision batch then goes out in smaller pieces for harness runs only (the batch size is a config knob already). |
| The harness's subscription limit runs out mid-chapter | `fail_request` with the reason, or silence → the 5-minute timeout. The chapter keeps everything already written and resumes at that stage. |

## Part E — code structure, auth and conventions

### What the LangChain MCP docs are, and what we take from them

[LangChain's MCP page](https://docs.langchain.com/oss/python/langchain/mcp) and its
[tools](https://docs.langchain.com/oss/python/langchain/mcp/tools.md),
[connections](https://docs.langchain.com/oss/python/langchain/mcp/connections.md) and
[auth](https://docs.langchain.com/oss/python/langchain/mcp/auth.md) pages describe the **client** side:
`MCPAdapter` (Python, built on FastMCP; `@langchain/mcp-adapters` in JS) loads a server's tools into a
LangChain agent. **We are building a server**, and our own LangChain code never consumes MCP tools, so the
adapter is not a dependency here. What carries over, because it is how a client like that will treat our
server:

| From the LangChain docs | What it means for our server |
|---|---|
| Auth: a **static bearer token** is the pattern for a pre-provisioned server ("no discovery, browser, or refresh"); OAuth 2.1 with dynamic client registration is for remote servers that issue their own credentials | One bearer token, checked on every request. No OAuth: there is one user, on the same machine, and the client never has to discover anything |
| Errors: a result with `isError: true` reaches the model as an error **it can read and recover from**; only transport failures raise | Every domain failure (busy chapter, bad input, expired request) is an `isError` result with a stable code. The harness fixes itself instead of the session crashing |
| Structured data rides as `structuredContent` (the adapter puts it in `artifact["structured_content"]`), apart from model-visible text | Read tools return `structuredContent` against an `outputSchema`, **plus** the same JSON as text (the spec's backward-compatibility rule) |
| Image blocks become normalised image content for the model | Vision requests go out as MCP `image` blocks in prompt order (`content.ts`) |
| Tools carry `annotations` (`read_only_hint`, `destructive_hint`) that clients use for approvals | Every tool is annotated. Read tools `readOnlyHint: true`; `merge_cast_members` `destructiveHint: true` and a `confirm` input |
| Tools are **reentrant**: a client may open, call and release per call, or hold one session | Every tool works on its own. Session state is only used to know *which harness owns a run*, never to authenticate |
| Elicitation surfaces as an interrupt the app answers | Not used in v1 (Claude Code support unverified); `answer_tags` is a plain tool |

### Library

- **The official TypeScript SDK, v2:** `@modelcontextprotocol/server` 2.3.1 + `@modelcontextprotocol/node` 2.1.1
  (exact versions, no caret). v2 is the current line; it implements the 2026-07-28 spec, takes **Standard
  Schema** (so the app's zod 4 schemas are used as they are), and ships `localhostHostValidation()` /
  `localhostOriginValidation()` for DNS-rebinding protection. Both publish CommonJS builds; stage 1 confirms they
  `require` in nextron's main bundle and boot in the packaged app (the missing-dep trap in CLAUDE.md).
- No Express: a plain `node:http` server, as the SDK's own Node example does. One fewer dependency.

### Layout

MCP is a **second API surface beside tRPC**, so it sits beside `trpc/`, not inside `features/`. That placement
is what makes the "nothing out of sync" rule cheap: tools call the **same tRPC procedures the renderer calls**,
through `appRouter.createCaller({})`, so they get the same zod input checks, the same guards and the same
`[ipc]` audit line in `main.log`. (`main/trpc/router.ts` never imports `main/mcp/`, so there is no cycle.)

```
main/shared/llm/
  agentScope.ts      AsyncLocalStorage: which harness session owns the current run (import-free)
  agentQueue.ts      the request queue: enqueue / lease / submit / fail / hold, idle + lease timers.
                     Electron-free; clock injected. Pinned by tools/checks/agentQueue.check.ts
  llmService.ts      + one private branch: inside an agent scope, the four methods enqueue instead of calling a provider

main/mcp/
  server.ts          node:http on 127.0.0.1:47123 → host guard → origin guard → bearer check → SDK transport.
                     start()/stop(); port fallback; started from main.ts when enabled; stop() rejects the queue
  token.ts           create / verify (crypto.timingSafeEqual) / rotate; stored sealed via shared/settings/secrets
  contract.ts        THE tool + prompt definitions: name, title, description, input/output zod schema, annotations.
                     Pure data, no handlers. Pinned by tools/checks/mcpContract.check.ts (snapshot)
  defineTool.ts      the one wrapper every handler goes through: parse input → run → map errors to the envelope →
                     log one [mcp] line → touch the owning run's idle clock → rate limit
  errors.ts          TRPCError / domain error → { code, message, details } (pure, checked)
  content.ts         ContentPart[] (LLMService) ↔ MCP content blocks, order kept (pure, checked)
  tasks.ts           background-task map for the non-blocking actions, with a TTL (electron-free)
  instructions.ts    the server instructions text (subagent per request, check state first, never invent rows)
  tools/
    queue.ts         next_request, submit_response, fail_request, list_requests, hold_run
    state.ts         get_app_status, get_settings, list_series, get_series, list_chapters,
                     get_chapter_status, get_chapter_content, list_chapter_tags, list_cast, list_ranges,
                     list_recent_jobs, get_usage, get_task
    runs.ts          start_chapter_run, rerun_chapter, cancel_run
    edit.ts          the B5 edit tools
    ranges.ts        create_range, update_range, generate_intro, generate_outro, generate_thumbnail, render_range
  prompts.ts         the B4 MCP prompts
  connect.ts         harness detection + `claude mcp add` / `codex mcp add` through execFile (no shell)
  router.ts          tRPC `mcp.*` for Settings: status, setEnabled, connect, disconnect, rotateToken
```

Every handler file reads the same way: look up the definition in `contract.ts`, call `defineTool` with a
handler that is a few lines of "call the procedure, shape the output". No base classes, no registry framework,
no DI container: `server.ts` imports the five tool files and registers what they export.

### Request path, end to end

```
harness ──HTTP POST /mcp──► server.ts
  1 Host header is 127.0.0.1:<port> / localhost:<port>?         no → 403   (SDK localhostHostValidation)
  2 Origin absent or loopback?                                   no → 403   (SDK localhostOriginValidation)
  3 Authorization: Bearer <token>, timing-safe equal?            no → 401   (token.ts; checked on EVERY request)
  4 body ≤ 4 MB?                                                 no → 413
  5 SDK transport (stateful session: randomUUID; clientInfo.name kept as the harness's label)
  6 defineTool: zod-parse input → handler → result | isError envelope; one [mcp] log line (no content, no token)
  7 handler → appRouter.createCaller({}).<procedure>(…)  — the same procedure the app's button calls
     start_chapter_run only: wrapped in withAgentScope({ sessionId, harness }) so its model calls queue
```

### Auth and safety rules (from the MCP security best practices)

| Rule | Implementation |
|---|---|
| Local HTTP servers **should require an authorization token** | 32 random bytes, base64url, sealed with `safeStorage` like the API keys. Rotate in Settings (connected harnesses are re-registered by the Connect button) |
| Servers **MUST verify all inbound requests** and **MUST NOT use sessions for authentication** | Bearer check on every request, before the transport. The session id only names the owner of a run |
| Session ids **MUST** be secure and non-deterministic | `randomUUID()` |
| DNS rebinding | Bind `127.0.0.1` only (never `0.0.0.0`), plus the SDK's Host and Origin guards |
| Servers **MUST** validate tool inputs, **rate limit**, **sanitise outputs** | zod on every input (twice for wrapped procedures: ours, then the procedure's); a small per-tool limit in `defineTool` (e.g. `start_chapter_run` 10/min); outputs never carry keys, file paths, media tokens or the bearer token |
| No token passthrough | The bearer token is ours alone; nothing from the harness is forwarded to OpenRouter/Gemini |
| One-click config **MUST** show what it runs and ask first | The Connect dialog shows the exact `claude mcp add …` line (token masked) and the allowed-tools change, and runs only on confirm. `execFile`, never a shell |
| Logs | `[mcp] <tool> <ms> <code> client=<name>`; inputs summarised by the existing `core/logSummary.ts`; `Authorization` never logged |

### Error envelope (one shape for every tool)

```json
{ "isError": true,
  "content": [{ "type": "text", "text": "{\"code\":\"CHAPTER_BUSY\",\"message\":\"my-series #37 is in narration\",\"details\":{\"runId\":\"…\",\"stage\":\"narration\"}}" }] }
```

| Code | When |
|---|---|
| `NOT_FOUND` | series / chapter / range / request id does not exist |
| `BAD_INPUT` | zod failure; `details.issues` lists each field |
| `CHAPTER_BUSY` | a run owns the rows this edit writes (`refuseIfChapterBusy`) |
| `NOT_READY` | not signed in, models still downloading, OpenRouter key missing for an image step |
| `REJECTED_OUTPUT` | `submit_response` failed the schema or `accept`; `details.errors`, `details.attemptsLeft` |
| `EXPIRED` / `NOT_OWNER` / `CANCELLED` | queue lease ended / another harness's request / Stop was pressed |
| `RATE_LIMITED` | `details.retryAfterSeconds` |
| `INTERNAL` | anything else; the message, never a stack |

### Contract conventions

- Names: lowercase `snake_case`, verb first, 3-64 chars (`list_series`, `start_chapter_run`). **Never renamed in
  place**: a breaking change is a new name; the old one stays one release with "deprecated" in its description.
- Descriptions say what the tool does, what it returns, and when **not** to use it (e.g. `start_chapter_run`:
  "Check get_chapter_status first").
- Every input field has a `.describe()`; no optional field without a default or a stated meaning.
- Big outputs are paged or capped (`get_chapter_content`: a panel range, ≤ 12 images per call).
- `contract.ts` is snapshotted by `mcpContract.check.ts`, so any change to a tool's name, schema or annotations
  shows up as a reviewed diff.

### Tests

| Level | What | Where |
|---|---|---|
| Pure | queue (accept, reject-then-fix, lease expiry, idle 5 min, hold, cancel, owner), error mapping, content mapping, contract snapshot | `tools/checks/*.check.ts` (`pnpm check`) |
| Protocol | a real MCP client talks to the dev app: initialize, list tools, call every read tool, a bad token (401), a bad Host (403) | the official MCP Inspector (`npx @modelcontextprotocol/inspector`) by hand in stage 3, then a short script in `tools/evals/` |
| End to end | Claude Code narrates one chapter; Codex reads state | by the user (it spends their limits) |

## Stages

Each stage follows the [delegate-stage](../../../.claude/skills/delegate-stage/SKILL.md) workflow.

| # | Stage | Done when |
|---|---|---|
| 1 | **Spike, ~1 h, no app code:** a throwaway MCP server under `tools/` with one `next_request` that returns a real vision batch (8 panel images). Measure what Claude Code and Codex accept: image blocks in tool results, the size limit (Claude Code's `MAX_MCP_OUTPUT_TOKENS`), and the exact Codex `mcp add` flags for HTTP with a bearer token. | The numbers are written into this plan, and the batch size or image cap is adjusted if needed |
| 2 | `agentScope.ts`, `agentQueue.ts` + `agentQueue.check.ts`; `LLMService` and the usage ledger in agent mode | `pnpm typecheck` + `pnpm check` pass. A check runs a fake narrate through the queue with a stub harness, covering accept, reject-then-fix, lease expiry, cancel, and that a call **outside** the scope never touches the queue |
| 3 | The MCP server, server instructions, auth and Origin, the enable toggle, B1 + B2 tools, `start_chapter_run` | From Claude Code, a plain chat ("what state is my-series in?") answers correctly, and "narrate chapter N" runs vision + narration for **one** chapter on the user's subscription (needs the user's go; it uses their limits). Compare its narration with the API baseline |
| 4 | The rest of B3 (non-blocking), the B4 prompts, `get_task` | `/mcp__narrator__narrate_chapter` runs end to end. `make_intro` writes an intro script through the queue. An app-button run during a harness run still uses the API models |
| 5 | The Settings → Agents panel and the Connect buttons (Claude Code + Codex) | Connect from a clean `~/.claude.json` with no terminal. Light and dark screenshots |
| 6 (later) | Claude Desktop `.mcpb` bridge | Install by double-click; `status` works from Claude Desktop |

## Not in this plan

- TTS through a harness, and the thumbnail image model through a harness.
- The app starting a harness by itself (spawning `claude -p` / the Codex SDK). The user chose MCP-only. Under
  Anthropic's terms (2026-02), subscription logins may not be used inside a third-party product, and this design
  never touches the harness's login.
- Editing tools (narration text, boxes, cast) for the harness. Those stay as UI clicks until a real session
  shows they are needed.

## Decisions (2026-10-23)

| Question | Answer |
|---|---|
| Idle timeout | **5 min** without contact from the owning harness, then the stage fails (the user's choice). `hold_run` pauses it |
| Port | **Fixed** `47123`, with a fallback that asks for Reconnect |
| Beta users | Decided after testing. The user will try it first and choose from that |
