# 39 — Dialogue mode: a chapter told as a conversation between hosts

Status: PLAN (2026-11-21). Developed on branch `dialogue-mode` (worktree `../naratorApp-dialogue`), integrated into the
app only when every stage below passes. Nothing here is built yet.

## What it is

Today a chapter video is one narrator. Dialogue mode replaces the narrator with **two or more hosts talking about the
chapter** (a recap podcast over the panels), each host a **different ElevenLabs voice that the app remembers**.
The app writes the conversation, sends it to ElevenLabs' **Text to Dialogue** endpoint, and ElevenLabs does the
multi-voice work: turn-taking, pacing between speakers, overlap. Then the existing video stage shows the panels
while the hosts talk.

Decided with the user (2026-11-21):

| Decision | Why |
|---|---|
| Hosts discussing the chapter, not "characters reading their own lines" | The user's intent; the cast-read variant needs speaker assignment that is still a dev-only labelling pass. |
| **One voice per host, remembered by the app**; each call carries the roster's voice ids | The app owns who is who; the vendor owns how it sounds together. |
| **ElevenLabs only** for now | Text to Dialogue is theirs. Gemini TTS multi-speaker was checked: two speakers at most and a reported "one voice for everything" bug. Other vendors later, behind the same port. |
| **The app does not align or layer voices.** No per-voice tracks, no overlap control, no mixing of separate voice files | ElevenLabs returns one finished audio. We only cut it at panel boundaries using the times it returns. Layering is a later feature. |
| Start simple and strong, improve slowly | Phase 1 below is the base; section "Later" is the list of what was left out on purpose. |

## What the vendor gives us (checked in docs 2026-11-21)

`POST /v1/text-to-dialogue/with-timestamps`, body `{ inputs: [{ text, voice_id }, …] }`:

- Returns **`audio_base64`**, **`voice_segments`** (per input line: `voice_id`, `start_time_seconds`, `end_time_seconds`,
  `dialogue_input_index`, character range) and **character-level `alignment`** (and `normalized_alignment`).
  So the times of every turn **and every word** come with the audio: **no aligner run, no Whisper**.
- At most **10 unique voice ids** per request. Keep the **total text at or below 2,000 characters** per request; longer
  scripts are split by us and joined. (This is the real constraint: a 66-panel chapter is about 5,000–6,000 characters,
  so 3 requests.)
- Audio tags (`[laughs]`, `[sighs]`, `[whispers]`, …) go inside a line's text: the dialogue mode of Eleven v3.
- Optional continuity fields, same idea as plan 35: `previous_request_ids` / `next_request_ids` (max 3) and
  `previous_text` / `future_text` (max 100 chars).
- Not in the docs I read (verify in D0, one tiny billed call): the `model_id` field and which models it accepts, the
  exact `request-id` header, `character-cost`, whether `with-timestamps` and the audio-effects `EffectsSpec` change the
  price, and the per-1,000-character price of dialogue (plain TTS is $0.08 per 1,000 for v3/v4/multilingual v2).
  Estimate: a chapter is **about 0.45 USD**.

## The shape of the work

```
chapter facts (vision, story memory, cast)
        │
  [write]  one model call (the "general"/narrate slot): the conversation as numbered TURNS {host, text, emotion}
        │
  [tag]    the existing attribution step: contiguous turn ranges → panels (validateAttribution, strict)
        │
  [voice]  chunks of ≤2,000 chars at panel boundaries → text-to-dialogue/with-timestamps, one after another,
           each stitched to the one before (request ids, else text)
        │
  [slice]  cut each chunk's audio at the middle of the silence between panels → one wav per panel
           + audio_results row (duration, word timings from the character alignment)
        │
  existing video stage (clipPlan, ken burns, subtitles) — unchanged
```

Why this fits what exists:

- **Write and tag are separate**, as in Shorts decision 3 and the narration stage. `narration/generation/phases.ts`
  `validateAttribution(chunks, segments, expectedIds)` already takes numbered `segments: string[]`; a conversation's
  turns are segments. A panel's text = its turns joined, speaker preserved by index. (Check in D2 that the function
  generalizes without a copy.)
- **Per-panel wav + `audio_results`** is what the video stage and subtitles already read, so they are untouched. The
  chapter is voiced in one go, then **sliced**; a billed engine's wav is already kept in `storage/voice/` (plan 35).
- **`remoteCall`** brings key, timeout, retry, the 429 cooldown, `RemoteError` (auth/quota stop the stage) and the ledger
  row; the dialogue call is a new adapter on it, not a new fetch loop. `continuity.ts` (plan 35) already decides ids
  vs text; only its text cap differs (100 characters here).
- Shorts (plan 32) is the precedent for "voice once → timed words → timeline", and `features/shorts/timeline.ts`
  `mapScriptWords` is the model for turning timed words back into script spans.

## Data model

Two new tables (one migration, drizzle `db:generate`, never hand-edited):

- **`dialogue_hosts`** — the roster, one set per series, falling back to an app default (like `voice_profile`):
  `id`, `series_slug` (null = app default), `position`, `name` ("Mia"), `role` (one sentence that steers the writer: "the
  one who tells it", "the one who asks what everyone is thinking"), `voice_id`, `voice_name`. ElevenLabs voice ids only.
  At most 10 per series (the vendor limit); the UI and writer start at 2.
- **`dialogue_turns`** — one chapter's script: `chapter_id`, `idx`, `host_id`, `text` (what is spoken, no tags),
  `tagged_text` (with audio tags, what is sent), `emotion`, `intensity`, `panel_id` (from the tag step),
  `start_s`, `end_s` (filled by voicing). Replaced as a set when the script is rewritten.

Plus `audio_results.speech_request_ids` (already there) now holds the chunk's request id for each panel cut from it, so a
re-voice of one chunk can stitch to its neighbours. Per-panel `narration_results` rows are still published (text = the
panel's turns as "Name: line", emotion/intensity = the strongest turn) because `audio_results.narration_result_id` and the
clip plan's emotion-based zoom both need them. A setting `series.mode` ('narration' | 'dialogue') is added in the
integration stage, not before.

## Phase 1 — the strong base (what gets built)

| # | Stage | Done when | Paid? |
|---|---|---|---|
| D0 | **Branch safety + live spike.** Run the branch dev app against a **copy** of userData (Electron `--user-data-dir`), never the live one: the dialogue migration would otherwise change the database `main` also uses. Then one tiny live call: 2 hosts, ~200 characters, `with-timestamps`. Save the response as a fixture; record model id, `request-id`, `character-cost`, price. | fixture in `tools/checks/fixtures/`; the open items above answered in this doc | yes, ~0.02 USD, **ask first** |
| D1 | **Script rules, import-free** (`features/dialogue/script.ts`): `DialogueTurn`, `normalizeScript` (the ONE validator: known hosts, no empty turn, no turn over N chars, tags only where allowed), `planChunks` (≤2,000 chars of `text`, split at panel boundaries, never mid-turn, max 10 hosts), `turnsToPanelText`. Check script, no I/O. | `tools/checks/dialogueScript.check.ts` green | no |
| D2 | **Writer** (`features/dialogue/graph.ts` + `prompts.ts`): write the conversation, then tag turns to panels with the existing attribution. Hosts, roles and memory come in the prompt. Rules: facts are the chapter's, hosts may react and wonder but not invent events, the conversation follows the panel order, short turns (one or two sentences), a host's voice is consistent. Dependencies injected, so it runs under plain node with a stub model. Prompt quality is tested the Shorts way: **no paid calls, answer through MCP subagents**, read the whole conversation. | writer check + a hand-read of 2 chapters, one dialogue-heavy and one action | no (stub + subagents) |
| D3 | **Voicing adapter** (`features/dialogue/voicing.ts`, `engines/elevenlabs/dialogue.ts`): chunk loop, one request at a time, continuity ids/text, parse `with-timestamps` (audio + `voice_segments` + alignment) into turn times and word times; decode mp3 → 24 kHz mono (`decodeSpeech`, speed 1: the hosts' pace is the vendor's). Errors: quota/auth stop the whole voicing once; a chunk failure retries that chunk only. **Tested with a fake transport** against the D0 fixture. | `tools/checks/dialogueVoicing.check.ts` green on the fixture | no |
| D4 | **Slicing** (`features/dialogue/slice.ts`, pure + a small file writer): one wav per panel, cut at the middle of the silence between the last turn of one panel and the first of the next (the cut is clamped inside the gap; if two panels' turns overlap, cut at the later turn's start). Word timings = the character alignment grouped into words (the same `WordTiming` the subtitles read, `aligner: 'elevenlabs'`). Writes `audio_results` and `narration_results`. | check: slices re-joined equal the chunk's length within one sample frame; a panel with 0 turns gets a hold, not a wav | no |
| D5 | **Host roster UI + voice picker** (`components/dialogue/`): Settings → Hosts (app default) and the series' override; each host a name, a role line, a voice from the account's ElevenLabs library (reuse `tts.elevenlabsCatalog`) and a ▶ that speaks one fixed line. Dark and light screenshots. | seen in both themes; typecheck/lint | no |
| D6 | **Chapter "Dialogue" view and a dev trigger** (still not in the pipeline): write, read and edit turns, voice, listen per chunk, see the panels with their turns. MCP tools `write_dialogue` / `voice_dialogue` for the same harness the narrator mode uses. | one real chapter written, voiced and played back in the app | yes, one chapter ≈ 0.45 USD, **ask first** |
| D7 | **Integrate.** `series.mode`, the stage handlers (`narration` writes the conversation, `tts` voices and slices it for a dialogue series), `ensurePanelAudio` refuses to re-voice a single dialogue panel (it would use one voice for a turn that belongs to a chunk) and says "re-voice the chapter's dialogue", clearing/re-narrating clears the turns, docs (`docs/desktop/stages/dialogue.md`, `tts.md`, `CLAUDE.md`), `pnpm check`/`typecheck`/`lint`/`smoke`. Merge `dialogue-mode` into `main`. | packaged smoke boots; a dialogue chapter renders end to end | one chapter |

D1–D4 are pure or fake-transport work and can be finished and tested with **no ElevenLabs spend** once D0's fixture
exists. D5–D6 need only a key. The branch is merged after D7, not before.

## Decisions the base makes (so they are not re-argued)

- **A turn is the unit of editing, a chunk the unit of voicing.** The vendor makes the turns of a request one performance,
  so a single panel's line is never re-voiced alone. Editing a turn re-voices its chunk (about 20–25 panels), stitched to
  the neighbouring chunks by request id when they are under two hours old, by the last 100 characters of text otherwise.
- **Chunks cut at panel boundaries**, because slicing needs a silence between panels. The writer is asked for turns that
  end where a panel's moment ends; `planChunks` never splits inside a turn and warns when one turn alone passes 2,000.
- **Speed and pause come from the vendor.** The per-emotion pacing table (speed, pre-roll pause) does not apply: there is
  no per-line speed and the hosts keep their own rhythm. A chapter-level speed multiplier (ffmpeg `atempo` on each slice,
  as plan 35 does) is allowed later; v1 plays at 1.0.
- **Hosts are not characters.** They are not cast members, not face-matched, and never named in vision or tags. Story
  characters appear in the conversation as the story's names, exactly as in narration (`{#3|…}` tags are resolved before
  the writer reads the facts, as narration does).
- **No new provider key.** It is the existing `elevenlabs` key (plan 35); a missing key fails before the first call with
  the Settings row to fix (`SettingsError` pattern).
- **Languages:** English only, like everything else (plan 25 is paused).

## Later (left out on purpose, in rough order)

1. Overlap and interruptions as a writer feature (`[interrupting]`, `[overlapping]` tags) once the base sounds right.
2. Per-host voice tuning (stability/similarity are request-wide today) and per-host audio effects (the API has `EffectsSpec`: filter, distance, pan: a host panned left, one right).
3. Subtitles by host (colour or name), and host names on screen.
4. A chapter speed multiplier and a loudness match against narration chapters, so a series can mix both modes.
5. Cast read: story characters voiced for their own lines (needs shipped speaker assignment, plan 26 and the speaker model).
6. Other vendors behind the same port (Gemini multi-speaker is two voices at most, today).
7. Dialogue for Shorts (plan 32).

## Risks

| Risk | What reduces it |
|---|---|
| The conversation drifts from the panel on screen | The tag step is strict (exactly-once coverage, panel order); the writer is told each turn belongs to what is being shown; D2's hand-read looks for drift. |
| Hosts invent plot | Same contract as narration: facts only, reactions allowed. Checked by reading, like plan 33. |
| Cutting between panels clips a breath or an overlap | Cut in the middle of the gap, never inside a turn; the check re-joins slices. Overlap tags stay off in v1. |
| 2,000-character requests make 3+ joins per chapter | Stitching by request id; chunks end at panel boundaries so the join is a cut that is already a pause. |
| Price or limits differ from the docs | D0's one call records them, and `character-cost` is logged on the first line of every chunk. |
| Branch and live data collide (migration) | D0: the branch app only ever runs on a copy of userData. Migrations are forward-only; do not run a branch build on the real library. |
| `main` moves under the branch | The branch is rebased on `main` before D7; the worktree has no overlap with other sessions' uncommitted work. |

## Files (new unless marked)

```
apps/desktop/main/features/dialogue/        script.ts  graph.ts  prompts.ts  voicing.ts  slice.ts  config.ts  router.ts
apps/desktop/main/features/tts/engines/elevenlabs/dialogue.ts   (the endpoint adapter; spec.ts/engine.ts unchanged)
apps/desktop/main/shared/db/schema.ts        (+ dialogue_hosts, dialogue_turns)   → pnpm db:generate
apps/desktop/main/shared/db/repository/      dialogueHosts.ts  dialogueTurns.ts
apps/desktop/main/mcp/tools/dialogue.ts
apps/desktop/renderer/components/dialogue/   HostsCard.tsx  DialogueView.tsx
apps/desktop/tools/checks/                   dialogueScript.check.ts  dialogueVoicing.check.ts  dialogueSlice.check.ts
docs/desktop/stages/dialogue.md              (at D7)
```
