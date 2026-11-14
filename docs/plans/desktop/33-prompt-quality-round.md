# 33 — Prompt quality round: an app contract under the narrator's voice, and the vision problem list

**Planned 2026-11-12. Round 1 committed and pushed 2026-11-13 (24a3cbd..8c4388f).** Decided 2026-11-12: D1 (a) house
style, D2 XML tags yes, D3 narration + vision first, D4 NO look-ahead (V3 dropped: the user is cutting image cost and
expects no real gain), D5 keep 20.

## Status

| Stage | State |
|---|---|
| P0 A/B tooling | **Done.** `tools/evals/narrate-ab.ts` (the stage's real prompt build from a DB COPY), `narration-metrics.ts` (per-1k metrics, parity with norm_metrics.py), `plainMain.ts` (a `~/` + electron-log shim) |
| P1 hygiene | **Done.** Every A2 row fixed |
| P2 system/user split | **Done.** Optional `system` on every LLMService call; `AgentRequest.system` shown first to the harness. The inert `convertSystemMessageToHumanContent` flag is deleted |
| P3 contract / style split | **Done.** `prompts/contract.ts` (system message, same for every series and mode), `prompts/houseStyle.ts`, mode style in `<style>`, data in XML tags |
| P4 rewrite | **Done, all five modes** (Witness 2026-11-13 round 1; Ghost, Herald, Descent, Riot 2026-11-13 round 2). See "Round 2" |
| P5 custom style | **Built and tested 2026-11-13** (anime-recap style matched with the custom style alone, Mad Demon ch1 narrated in the app; see `tools/baselines/ab/custom-style-anime-recap/`). Mode `custom`: `series.narrator_style` (≤ 6,000 chars) replaces the mode's voice in `<style>`; `narrator_house_style` keeps or drops the house style (and its read-back). Settings card: "Write your own", "Start from" a built-in voice, a one-batch preview on the narrate model. MCP `update_series`/`get_series` carry both fields. Save round-trip verified in the app; the preview's paid call was NOT run |
| V1 vision hygiene | **Done** (typos; the motion-rule fix) |
| V2 looser naming | **Built, unverified live (ch61 had no name cards).** Intro cards and captions name a figure, in vision and castResolve. Also fixed: `isDescriptor` refused names like "Lee In-ho" |
| V3 look-ahead | **Dropped** by the user |
| V4 text cast sheet | Not started |
| V5 vision system split | **Done** |
| V7 OCR cleanup | Not started |
| O1 other prompts | **Done 2026-11-14, deliberately small.** Audited all five; one structure fix (castResolve) and two wording fixes. See "O1 outcome" |

**Round 1, committed 2026-11-13: P0, P1, V1, P2, V2, V5, P3 and P4.** Measured on RV ch30 (one sample per prompt). The
texts are in `tools/baselines/ab/rv-ch30/sonnet/` and `…/haiku/`.

- **P3** moved the rules into contract / house style / mode style and XML tags, and changed no wording. No regression.
- **P4** is a rewrite for SMOOTH narration (the user's goal; "our MC" is not a goal, and that quota was removed):
  - one rule per idea, worded positively;
  - the Witness contradictions are gone ("not judged by a checklist", "doesn't need permission from the prompt");
  - no series-specific examples (Angelini, Davina/Valentine, Mikey/Gabriel were in the general prompt);
  - `<cast>` carries names only (descriptions are in `<character_notes>`);
  - a word ceiling sits in `<length>` and again at the end;
  - per-mode checks at the end (`getNarrationStyleCheck`; Witness has one);
  - em dashes become commas in `cleanNarrationText`, in code.

| | old prompt | P4 |
|---|---|---|
| tokens per batch | 15.6k | **9.4k** |
| instruction words | 5,524 | **2,100** |
| Sonnet: words (budget 1,209, ceiling 1,330) | 1,423 | **1,304** |
| Sonnet: quality | good | same, slightly more vivid; no contradictions |
| Haiku: em dashes per 1k | 6.4 | **0** (code) |
| Haiku: avg words per sentence | 9.2 | 9.5 (still choppy) |

**Lessons, measured:**
- A rule stated only mid-prompt is not followed; the same rule at the end is.
- A compact rule without a contrastive example is lost on a weak model; Sonnet doesn't need the example.
- The weak model's choppiness is NOT a prompt problem. Haiku writes ~9 words per sentence under every version and
  relays faces from the facts. It mirrors the shape of the vision facts.

## RV ch30 in the app, judged 2026-11-13

Re-narrated in the real app on the P4 prompt (production narrate model), then voiced and rendered. Texts:
`tools/baselines/ab/rv-ch30/current-narration.txt` (before) and `app-p4-narration.txt` (after).

| per 1k words | before | P4 |
|---|---|---|
| names | 46.2 | **33.6** |
| reported-speech verbs | 19.2 | **15.8** |
| repeated sentence openings | 4.6 | **2.1** |
| words (budget 1,209, ceiling 1,330) | 1,300 | 1,459 (**over the ceiling by 10%**) |

**Verdict: better, keep it.** The dialogue scenes are clearly smoother: the proposal, the carriage and the
guild hall read as one person telling a story ("which is closer to the truth than it looks, because…"), and the
choppy two-word lines of the old text ("He should be finished." "The dagger only scratched him.") are mostly gone.
Exposition is clearer too: the slab's inverted Outer Gods is explained, where the old text only flagged it, and
characters get one identifying clause on return ("the silver-haired Sin of Wrath"). The old "the story cuts to"
page wording is gone.

**What got worse, all general (not this series):**
1. **It describes the art.** Colours, clothes and poses come straight from the facts: yellow then blue lightning,
   "blood spotting his white clothes", "Evan, sword braced below, can only stare up", "face down beside his dagger".
   The contract says to use these "to understand, not to describe", but that rule sits mid-prompt and no check at the
   end repeats it (the measured lesson: mid-prompt rules are not followed). This is most of the 10% over-length.
   **Fix:** a read-back item ("Did you describe a colour, a garment or a pose? Cut it unless the story needs it").
2. **The action opening backtracks.** Kick, then the spell, then "her kick reaches Ralga first". The cause is upstream:
   panel 1's vision facts guess ("trying to get to something and cut it off") and the narrator copied the guess
   ("racing to cut off whatever is coming for Alan"). **Fix:** a house-style line that action is told in the order it
   happens, plus the vision side (a Continuity field may not guess intent; V-list).
3. **A wrong time word.** The slab visit is told with "Later," though it sits inside the recalled tower trip. The
   rule asks for every jump to be said, so the model says one even when it is unsure which way it goes. **Fix:**
   reword to "say the jump the facts show; for a memory, say it is a memory".
4. **The ending is flatter.** "All she says is what" vs the old "bares her teeth and asks what she just heard": the
   no-faces rule cut a reaction that WAS the beat. Watch it; don't loosen the rule for one line.

Not a regression: the old text explained how Kalman lost ("the blow tore straight through him"); the facts never show
that, so the new "the threat is gone as fast as it came" is the faithful one.

## Round 2, 2026-11-13: P4 for every mode, and P5

**P4 for Ghost, Herald, Descent and Riot**, the Witness recipe: the voice first, one rule per idea worded as what to do,
the ban lists turned into "instead" lines, at most one generic `<example>` per mode, and a short mode check at the end
(`getNarrationStyleCheck` now returns one for every mode). Removed:
- `actionDna.ts` and the Descent/Riot DNA blocks (folded into each voice);
- every rule the contract or house style already states (output format, name tags, the shared OUTPUT block);
- a series-specific example (a named major and sergeant in Ghost);
- Riot's emotion-tagging section, which the narrate call never used (tagging is a separate prompt);
- stale wording ("panel", "panel IDs", "the shared rules").

Found and fixed in the A/B: "present tense" lived only in Witness and the old Riot DNA, so the house style now states it
for every mode.

A/B (Sonnet narrator-writer, batches 1-2, one sample each; every mode on Return of the Mad Demon ch1, Riot also on True
Beauty ch7 so the result isn't fitted to one series). Texts are in `tools/baselines/ab/p4-modes/`. Per 1k words, old → new:

| | Ghost | Herald | Descent | Riot (MD) | Riot (TB) |
|---|---|---|---|---|---|
| style chars, batch 1 | 34.6k → 27.6k | 32.7k → 27.6k | 32.5k → 28.0k | 38.2k → 30.2k | 27.6k → 19.5k |
| connectives | 14.1 → 16.1 | 19.3 → 14.3 | 5.5 → **16.2** | 17.5 → 17.7 | 25.8 → 25.8 |
| repeated openings | 28.1 → 21.0 | 19.3 → 19.6 | 52.7 → **28.9** | 21.1 → 24.7 | 0 → 0 |
| visual inventory | 5.3 → **1.6** | 1.8 → 1.8 | 3.6 → 3.6 | 3.5 → 1.8 | 11.9 → **7.4** |

No regression above one-sample noise; Descent improved most (it used to stack clipped fragments). Herald's new opening
starts on the before-state as its voice asks. Ghost ran 620 words against a 572 ceiling on two batches: watch it.

## RV ch61 in the app, judged 2026-11-14

Narrated 2026-11-14 12:40 by Claude Code (Opus 5.5) over the MCP harness on the current prompt (Witness, interior peaks),
then voiced and rendered. An earlier Codex narration from 2026-11-13 was replaced; vision was Codex. 84 narrated panels
of 102, about 1,630 words against a target of about 1,330.

**Verdict: strong, ship as is.** I read all 102 panels' facts against the text.
- **Faithful.** Every beat is told and nothing is invented. Theon's reveal lands in order (the ritual, "the ruins
  require at least twenty hearts", the death seal, "thanks her for her heart"), and so does the turn that makes the
  scene: "This is not a record at all. It is an incantation."
- **Easy to follow by ear.** Every jump is said ("Back in the capital", "Meanwhile, deep in the Ronobelli Jungle", "At
  that same moment, far away in the dungeons of the Holy Kingdom"). The flashback has its own entry. A world term
  (magical ruins) is explained once.
- **Smooth, with range.** Sian's opening is light, Alan's gamer dread gets its dry lines ("decides a jungle is still a
  jungle, which is to say hell"), the massacre is plain and fast, and the Eliban close is cold ("is simply not
  allowed"). Interior lines stay rare.
- **Names are right.** Lianne, Theon, Sian, Eliban and Anderde are correct. Anderde is the same man as tags `#14` and
  `#18`, and both are told as Anderde, which his own line gives. One-off figures stayed descriptions.

| per 1k words | ch30 before | ch30 P4 | ch61 |
|---|---|---|---|
| visual inventory | 1.5 | 1.4 | **0.6** |
| repeated sentence openings | 4.6 | 2.1 | **0** |
| reported-speech verbs (reference band 10.4-10.7) | 19.2 | 15.8 | **10.4** |
| connectives | 23.1 | 24.0 | 19.6 |
| page words, em dashes | 0 | 0 | 0 |

**Rough spots, all small:**
1. "One of the mercenaries and the others keep swinging" repeats the line before it (a `{#17|one of the mercenaries}`
   tag placed straight after "the mercenaries").
2. The stone that hits Theon has no thrower in the facts, so the beat hangs. That is faithful; it only reads oddly.
3. The flashback's "the creature" has no antecedent inside this chapter. One clause from story memory would fix it.
4. The facts carry OCR noise (`LISING MAGIC`, `ITHE 4 GREAT FACTIONS|`, `[1OO DEMONS]`). The narrator read through
   it; a weaker model might not. This is what V7 is for.

**Caveat:** a strong model wrote this, not Sonnet and not the production GLM-5.3 (its OpenRouter credits are spent).
It shows the prompt and the facts are sound. It does not show the production model matches it.

**Decisions from the user, 2026-11-14.** These supersede the ch30 items above.
1. Art description and the word ceiling are soft preferences. Engaging narration matters more. No fix, no enforcement.
2. Guessed names stay while they are right. ch61 had none wrong. Revisit only when a wrong guess shows up.
3. The narration prompt work is closed.

## O1 outcome, 2026-11-14

The audit rule was "change only where the audit finds a real conflict". It found little. In this database these prompts
have run 4-6 times each (thumbnail hook, thumbnail prompt, intro) and about 100 times for castResolve, and none of
their failures trace to the prompt: the ones on record are OpenRouter credit errors. The thumbnail text is also about
14 KB, not 32 KB (the rest of that file is comments). Eval tool: `tools/evals/thumbnail-hook-ab.ts`. Baselines:
`tools/baselines/ab/o1-other-prompts/`.

| Prompt | Finding | Done |
|---|---|---|
| castResolve | `RESOLVE_GROUPS_SYSTEM` was named as a system message but sent inside the user text, ahead of the data. That leaves the "every tag must appear" rule at the front of a long JSON block, the position the narration A/Bs showed goes unfollowed. | **Fixed.** Rules go as `system`, the chapter in `<chapter>`, a one-line tail last (`buildResolveGroupsPrompt`). Wording moved, not changed. 20-group check on RV ch61, two runs per version: all 20 tags answered every time, and old-vs-old agreement (16/20) is as low as old-vs-new (16-17/20), so quality is neutral |
| Thumbnail hook pick, shortlist | Rubric first, 36 KB of data last. The code's own comment records a recency failure from an earlier range, worked around with `chapterPeaks`. | **Not changed.** Baseline on RV ch55-60 (the biggest moment is in the FIRST chapter): both Sonnet runs filled all six `chapterPeaks` and picked it. At the ceiling there is nothing to improve. Revisit only on a wrong pick from the production model |
| Thumbnail writer, review, edit, fix | Rules and the safety limits already come last; no series examples | No change. Added a check that the edit and fix prompts still carry all four safety limits (they are worded separately in three places) |
| Intro | Emotion list was hard-coded; the project rule is that the set is narration's `EMOTIONS`, never a second list. Rules and output shape already come last, no examples | **Fixed** (drift guard: the list was identical today) |
| Shorts | Scope prompt said "the rules below" and has none. Rules-first order is covered by the code's own check-and-revise loop | **Fixed** the wording. Structure unchanged |
| Memory | Small (2.8 KB), rules already last, no conflict | No change |

Not done on purpose: moving the intro, shorts and thumbnail rules into `system`. Their rules sit LAST in the user
message, which is where the measured lesson says they are followed, so a split would move them away from it.

## Remaining work: implementation plan

No paid calls anywhere below. Narration and vision runs go through Sonnet over the MCP harness, and A/Bs through the
`narrator-writer` agent.

| # | Stage | Effort | ROI | Needs |
|---|---|---|---|---|
| R1 | Custom style polish | S | medium | nothing |
| R2 | V7 OCR cleanup | M | high on the roadmap, medium on today's video | the local OCR model |
| R3 | V2 live check | none | medium | the next chapter with name cards |
| R4 | V4 text cast sheet | S-M | medium | R3's result |
| R5 | O1 other prompts | M | low-medium | **done 2026-11-14** |

**R1. Custom style polish.** Three small pieces; commit them together.
- **Person clash.** "Third person, interior peaks" asks for present-tense inner lines, which fights a past-tense custom
  style. In `seriesNarrator`/`validateNarrationPerson`, `custom` + `interior_peaks` resolves to `third`. In
  `NarrationSettingsCard.tsx`, while the mode is `custom`, the person select drops `interior_peaks`, and a saved
  `interior_peaks` shows as Third person. Check in `narration.check.ts` (a custom mode never gets the interior-peaks
  block), plus a light and dark screenshot.
- **A starter for the fast anime-recap voice.** "Start from" now lists only the five built-in voices. Add the tested
  v3 text (`tools/baselines/ab/custom-style-anime-recap/style-v3.txt`) as a sixth starter, "Fast recap (past tense)",
  so a creator sees what a full custom style looks like. The text is generic: no series names, no lines from the
  reference video. Check that a starter fits `CUSTOM_STYLE_MAX` (the check already does this for the built-in five).
- **Not building:** a free preview through the harness. The preview button needs a narrate model the app can call
  itself. Creators bring their own key, so it works for them. For a free test, `narrate-ab --style-file` plus a
  subagent already does it. Press the button once when a funded model is set.

**R2. V7 OCR cleanup.** Spec as in V7 above: a watermark filter, an SFX versus bubble split, and reading order inside
a panel, in `ml/ppocr.ts` and `features/vision/textOnly.ts`. Start by listing the noise `eval:ocr-vision` finds on RV
ch61 and ch30. Order: watermark filter first (cheapest, safest), then the split, then reading order. Target: the
share of panels within 10% CER on `eval:ocr-vision` goes from 80% to 90%. Run model evals one at a time: the 26 GB machine has run out of memory on overlapping runs.

**R3. V2 live check.** Costs nothing. When a chapter with name cards or intro captions comes through, see whether the
figure is named without a hand fix. ch61 had none, so it did not test this.

**R4. V4 text cast sheet.** Only if R3 shows naming still falls short. Vision gets the chapter's likely cast as text.
The looks line may need writing first, since `character_notes` describe the story, not the looks. Verify against
`speaker_labels` on ch29 and ch30.

**R5. O1 other prompts.** Done. See "O1 outcome" above.

**Also waiting on the user:**
- Mad Demon is on the custom v3 style now; say if it should go back to Riot.
- The three untracked items `apps/desktop/tools/training/`, `output/` and `phase1.pid`: delete or gitignore?
- Three commits from another session are unpushed (`da55268`, `e595c3c`, `fbd65dd`).

---

Two inputs:

- the 2026-11-12 audit of every narration prompt;
- the vision problems found across five earlier sessions, listed in Part B.

The user's goal: the base prompt should state only how the app works, what the narrator is given and what it must
return. Voice lives entirely in the personality (Ghost, Witness, Riot, …), so that a creator can later write their
own personality (stage P5).

Each stage follows the [delegate-stage](../../../.claude/skills/delegate-stage/SKILL.md) workflow. Paid model calls
are not allowed: every A/B in this plan runs through the existing narrate bake-off harness with Claude subagents
(`narrator-writer`), not the API.

## Decisions the user needs to make

| # | Question | Options | Recommendation |
|---|---|---|---|
| D1 | Should built-in personalities share a "house style" block (the style rules now in `CHANNEL_DNA_CORE`)? | **(a)** Yes: each built-in mode = house style + its own voice, and a custom style may opt out. **(b)** No: each mode is self-contained. | **(a).** Each house rule was added to fix a measured failure (39 quotes per 1k words on Aug 28, "police report" naming, the 6× repeated sentence shape). Copying them into five files means five drifting copies. |
| D2 | Should data go in XML tags (`<panel_facts>`, `<cast>`, …)? | Yes / Markdown headings only | **Yes.** It separates data from instructions, and Google's and Anthropic's guides both recommend it. It doesn't clash with the `{#3\|…}` name tags. |
| D3 | Should the system/user message split go to every LLM call, or narration only? | All calls / narration and vision first | **Narration and vision first.** The other flows copy the pattern in O1. |
| D4 | Vision: may it see more than one previous panel (V3)? | Next-panel look-ahead image / previous batch's text / both / neither | **Look-ahead only, measured first.** It's +1 image per batch (about +15% vision cost) and doesn't touch concurrency. See V3 for why text-line batching is NOT proposed again. |
| D5 | Narration batch size (panel drift) | 20 (today) / 12 | **Keep 20 until P0 can measure drift.** 12 means about 1.7× the calls. |

---

## Part A — Narration prompt findings

### How it is wired today

Each batch sends ONE user message and no system message (`llmService.generate` → `HumanMessage`, `shared/llm/llmService.ts:178`):

```
personality PROMPT (5–13 KB) → ACTIVE PERSON → CHANNEL_DNA_CORE (30 KB) → MODE DNA
→ PROSE_OUTPUT → [CHAPTER_OPEN] → series + cast → story memory, prior panels, character cards,
panel facts, length → FINAL_CHECK
```

That is 40–50 KB of fixed text before any panel facts. `tag` (`buildTagPrompt`) is mechanical and already well designed:
it picks segment ranges and never returns text. The agent path (`LLMService.ask` → agentQueue → MCP) receives the same single block.

### A1. The "shared rules" are mostly style

`CHANNEL_DNA_CORE` (`features/narration/prompts/common.ts:295`) mixes two kinds of rule:

| Contract: how the app works (stays in the base) | Style: the narrator's voice (moves to house style or a personality) |
|---|---|
| A narrated video: a panel stays on screen exactly as long as its line takes to say, and the viewer can't read bubbles | Never quote dialogue; use reported speech |
| What the input labels mean: `X (thinking)`, `Narrator`, `System`, `Off-panel`, `#3` | Never name an emotion, never read out a face |
| Name tags `{#3\|desc}` / `{n1\|…}`: syntax, consistency, never guess a name | Name a person once per scene, then pronouns or role tags |
| A panel the narration never touches is cut from the video | One beat per line; "tell the beat, don't characterise it" |
| Don't invent events, because the next chapter builds on them; resolve contradictions, don't hedge | Register (keep the crude word), pacing advice |
| Plain spoken text: no markdown, no em dashes; one continuous telling, no panel markers | The narrator's stance ("wit, dry humour, already in the room") |
| Length budget (the computed `## Length` block) | Never say it twice; never reuse a sentence shape |
| Active person (first / third / interior peaks): a series setting | Clarity rules: say time jumps, explain world terms (a default worth keeping as house style) |

The result: a creator's own style would be overruled by about 30 KB of opinions. The Raising Villains comparison showed
it. The YouTube recap's softer "our MC" voice is impossible now, because the core enforces "name once, then role tag"
and Ghost and Herald ban "our guy / our hero" outright.

### A2. Contradictions and stale text

| Where | Problem |
|---|---|
| `personality/actionDna.ts` (Ghost, Herald) | "Talk DIRECTLY to the viewer. They SEE the panel" contradicts the core ("the viewer never reads a bubble") and Witness ("never address the viewer") |
| `actionDna.ts`, `riot.ts`, the computed `## Length` | Three different budgets: 250–350 words per 20 panels; 250, never past 320; and wordsPerPanel × panels |
| `ghost.ts` | "Skip panels… (empty narration in JSON)": narrate stopped returning JSON long ago |
| `ghost.ts` | "Unnamed figures: describe by action… 'the figure in the doorway'" fights the name-tag system |
| `ghost.ts` | "Never name a character before the story confirms it" partly duplicates the core's naming rules |
| `witness.ts` | "see AUDIO IS THE ONLY CHANNEL": that section no longer exists (now WHAT YOU ARE WRITING) |
| Ghost, Herald, Descent, Riot | Talk in per-panel units ("most panels take one or two sentences", "Panel A / Panel B", "ellipsis twice per panel") while PROSE_OUTPUT says ignore panel boundaries |
| Ghost, Herald, Descent | Each repeats the TTS rules, and their ellipsis rules differ |

### A3. Technique

- **Three delimiter styles in one prompt:** `━━ BANNERS ━━`, `## Markdown`, and CAPS headers, with instructions and data styled the same.
- **Mostly negative rules:** "never / do not / don't" appears about 65 times in `common.ts`, 31 in `riot.ts`, 23 in `ghost.ts`. The "examples are shapes, not content" block exists only because examples leak into the output. Fewer examples, each in an `<example>` tag, fix that at the source.
- **No system role.** OpenRouter can only cache a prefix that is the same on every call. `pinRouting` (`llmService.ts:181`) already exists because an unpinned pool never warmed narrate's cache. Gemini's provider sets `convertSystemMessageToHumanContent: true` (`providers.ts:109`), so on direct Gemini a system message is folded into the user turn anyway.
- **The prompt tail works** (riot.check.ts asserts FINAL_CHECK stays last). Keep the mechanism, but the contract's tail should hold only contract items. Style self-checks move to each style's own tail.

---

## Part B — Vision problems (collected from sessions 2026-08-07 … 2026-11-09)

| Source session | Date | What it covered |
|---|---|---|
| Vision/narration architecture review | Aug 7–8 | ch8 Mafia Nanny: skipped dialogue, panel drift |
| "Speaker assignment review" | Oct 17 | The user's goal: the vision model should study expressions and movement physics, with speakers offloaded so a cheaper model can do it |
| "Chapter 37 narrator corrections" | Nov 3 | ch37: text-only panels 10, 12, 14, 43, … not handled |
| "MCP open for narrator app" | Nov 2–4 | ch36 fight analysis, plan 31 (built, then reverted), Re:Verse, naming cases on ch46/47 |
| "Data quality and model readiness" | Nov 8–9 | Vision cost, speaker accuracy, OCR vs vision |

### B-A. Context: what one vision call can see

1. **One previous panel, as an image only.** `planBatches` (`features/vision/graph.ts:233`) gives each batch of
   `PANEL_VISION_BATCH_SIZE` = 6 one context image, the previous batch's last panel. It gets none of that batch's
   output (scene, dialogue, who's who), because batches run 4 at a time (`VISION_CONCURRENCY`). At most 7 images of story per call. **Open.**
2. **No look-ahead.** The prompt says to judge motion direction from the panels before AND after (`panelVision.ts:135`).
   A batch's last panel has no "after". **Open.**
3. **The prompt contradicts itself on motion.** "THIS FRAME, THIS INSTANT… nothing on either side of it" (`:141`) vs
   "use the panels before and after it to decide which way it is going" (`:135`). Plan 31 Part C replaced the ban with
   its reason: no gain, ch30 worse, reverted. **Open.**
4. **The motion-line rule is full of typos** (`:139`: "convaied", "arround", "movememnt", "direstion", "desided"). It is
   the one rule aimed directly at physics. **Open, trivial.**

### B-B. Text-only panels

5. **They were pulled out of vision entirely:** lone bubbles and caption cards went to OCR, and vision never saw the
   line that explains the art around it. Root cause #1 on ch36, and seen again on ch37.
6. **Now:** OCR lines sit as text between the images in sequence order (plan 31 B1, re-added Nov 4; `vision.ts:117`).
   Measured with plan 31 Part B: +5 agreements on ch36, worse on held-out ch29/30, net 0. ch47/48 were judged by eye,
   with no control run. **Shipped, unproven.**
7. **The text-only verdict misfires** (`shared/media/textOnlyPanel.ts`). The planned fix is a `text_only` class in the
   facebubble detector (training wishlist). **Out of scope here.**

### B-C. Identity and naming

8. **The vision prompt has no cast sheet.** In fights, faces are too small for the matcher, so figures stay `#N` or become descriptions. **Open.**
9. **Naming is too strict** (the user, Nov 4). "Never lift a name from a sign, title, heading or credit" (`:79`) also
   blocks character intro cards and "Captain of X, 'Name'" captions:
   - ch46: Tertogan stayed "the captain";
   - ch47: the four pirate lords and Tertogan were refused, and castResolve ignored them as "only title cards". Fixing it by hand took 15 panels.

   **Open, wanted.**
10. **Hedging drops names downstream:** vision writes "not settled by this panel", and narration drops the name or the action. **Open.**

### B-D. Perception: a model limit

11. **Misread objects and actions:** a claw vs a hand, a kick vs a spear. Prompt wording moved these errors around
    (plan 31 B and C, measured, reverted), matching Re:Verse ("beyond prompting"). **Not a prompt problem.** The levers are a stronger model or local detectors.

### B-E. The narrator side of the same chain

12. **The narrator never sees images** and works in 20-panel windows from text facts.
13. **Panel drift** (ch8, panels 8–10): vision got all three right, and narration merged them into one subject. The lever is `narrationBatchSize` (D5).

### B-F. Cost and the cheaper-model path

14. **About 1,070 tokens per image regardless of size** (Gemini 3.8 Flash), so cropping saves nothing. Images ≈ 48% of
    a vision call. Vision ≈ $0.15 of a ~$0.38 RV chapter.
15. **Speaker naming is what blocks a cheaper vision model:**
    - Gemini is right 88–93% of the time; the local model 65% on its hard set.
    - Offscreen bubbles (~17%) need story context.
    - Luna failed exactly on speaker swaps.

    Roadmap: plans 26 and 29 and the facebubble wishlist, not this plan.
16. **Local OCR vs Gemini's dialogue:** 80% of panels within 10% character error rate (86% when OCR is sure). The gap is
    mostly extra text (watermarks, SFX like "gulp") and line order, which is fixable without a new model. **Open, V7.**
17. **(Aug, never re-checked)** Cast reference face images were re-sent on every batch. Today vision draws face tags on
    the panel instead (`vision.ts:40`), so this is probably gone. Confirm in V5.

### B-G. Prompt format

18. **`PANEL_VISION_SYSTEM` is sent as the first text part of the user message** (`vision.ts:78`), with the same mixed
    delimiters and mostly negative rules as narration.

### Standing decisions (do not re-litigate)

- **No prompt tweaks or text-line batching aimed at fight chapters.** Tried, measured, reverted (plan 31). A new approach is needed, and the user decides which.
- **No rigid rule lists.** The test set is RV **ch29 and ch30**, not ch36.
- **Local OCR stays.** It is step one of moving speakers to a local model.
- **Ask before changing vision naming wording.** This plan is that ask (V2).

---

## Part C — The changes

Effort: S < 1 day, M 1–3 days, L more. ROI = the impact on video quality or product reach, per unit of effort and risk.

### P0 — A/B baseline on the existing bake-off harness (M) — do first

**What**
- Extend `tools/evals/narrate-prompts.ts` to emit each batch's prompt twice, from the OLD builder and the NEW one (a `--builder` flag), for RV ch29 and ch30 plus one Mafia Nanny chapter.
- `narrator-writer` subagents write both through `narrate-next.ts`, as in the model bake-off.
- Add a small metrics script, a port of `norm_metrics.py`, computing per 1k words: quoted speech, reported-speech verbs, name mentions per person, "our MC"-style references, repeated sentence openings, and page words (panel / caption / off-screen).
- A blind Sonnet judge reads both versions next to the reviewed narration and the YouTube transcript.

**Pros**
- Every later stage gets a number, not a vibe.
- No paid calls.
- Reuses the harness, the subagent and the transcripts already collected.

**Cons**
- Sonnet stands in for Gemini or DeepSeek, so absolute quality differs. Only the *difference* between prompts is trusted.
- Judge noise is ±1 per count (measured in plan 31).

**ROI: high.** Without it, P1 and P3 are blind edits.

**Verify**
- The OLD builder reproduces today's prompt byte for byte (check against `buildNarrationPrompt`).
- The metrics script reproduces the Aug 28 table's ref and ours numbers on the saved texts.

### P1 — Hygiene: fix every A2 row and the vision typos (S) — no restructure

**What**
- Delete or correct each line in A2:
  - one length budget: the computed block, with the modes' word counts removed;
  - remove ActionDNA's "talk directly to the viewer";
  - fix the JSON, panel-unit and missing-section references;
  - drop the duplicate TTS blocks from the modes, since the core has them.
- Fix the spelling of the motion-line rule (`panelVision.ts:139`), keeping its meaning.

**Pros**
- Removes conflicting signals the model has to pick between.
- About 3 KB smaller.
- Lowest risk in the plan.

**Cons**
- Ghost and Herald lose the "talk to the viewer" line. If their output relied on it, P0 shows it.

**ROI: very high** (an hour of edits, real conflicts gone).

**Verify:** P0 on ch29 and ch30, old vs P1. `pnpm typecheck`, `pnpm check` (riot.check.ts).

### P2 — A system/user split in LLMService (M)

**What**
- `generate`, `generateParsed` and `generateWithContent` take an optional `system: string`. LangChain gets a `SystemMessage` plus the `HumanMessage`.
- The agent path (`ask` → agentQueue) carries `system` as its own field. The MCP request header shows it before the prompt blocks, so harness runs see the same split.
- Gemini direct: leave `convertSystemMessageToHumanContent: true` for this stage, so behaviour is unchanged. Trying `false` (a real systemInstruction) is a separate measured flip.
- No caller changes in this stage.

**Pros**
- Gives P3 and V5 a real place for the contract.
- A stable prefix lets OpenRouter and Anthropic-style caches hit.
- Models treat the system role as the rules that outrank the user content, which is what P5 needs ("the contract wins over a custom style").

**Cons**
- Touches the one class every paid path goes through, plus the agent request format the MCP tools document.
- The cache saving only shows on API runs (the user runs through the harness today).

**ROI: medium alone, high as P3's enabler.**

**Verify:**
- `tools/checks/llmRetry.check.ts` gains a case where `system` reaches the stub model as a `SystemMessage`.
- An agent request shows `system`.
- The packaged app boots (`pnpm -C apps/desktop smoke`).

### P3 — The narration contract and style split (L) — the main ask

**What**

New layout under `features/narration/prompts/`:

```
contract.ts     the app's rules (Part A1, left column) + the output contract + ACTIVE PERSON
                + the contract tail (name tags, page words, plain text). ~5–6 KB. Goes in `system`.
houseStyle.ts   the style rules from CHANNEL_DNA_CORE (A1, right column), rewritten per A3:
                positive wording, few examples, each in <example>. Shared by built-in modes (D1a).
personality/*   one style per mode: PROMPT + DNA merged, A2 fixed, its own short self-check.
narration.ts    buildNarrationPrompt → { system, user }.
```

User message layout (D2):

```
<style> house style + the mode's voice </style>
<series>…</series> <cast>…</cast> <story_so_far>…</story_so_far> <character_notes>…</character_notes>
<prior_panels>…</prior_panels> <panel_facts>…</panel_facts> <length>…</length>
Task: one sentence.
Style self-check (from the mode), then the contract tail last.
```

- `cleanNarrationText` also strips stray `<…>` tags.
- `tag`'s prompt gets the same tags for its data. Its rules stay.

**Pros**
- Makes custom styles possible (P5).
- Removes the overrides that blocked a softer, "our MC" voice.
- One source per rule.
- Built-in modes keep every measured fix through house style.

**Cons**
- Largest quality risk in the plan. Moving text changes its position, and position is measured to matter (FINAL_CHECK). The contract tail and per-style tails keep the end-of-prompt mechanism, but P0 must show no regression on quotes, names and repeats before the old builder is deleted.
- Rewording house style into positive form can quietly weaken a rule.

**ROI: high** (product reach plus fewer conflicts). Quality impact unknown until P0 measures it.

**Verify**
- P0, old vs P3, on ch29, ch30 and Mafia Nanny, across Witness, Ghost and Riot.
- riot.check.ts is updated to assert that the contract tail is last.
- `pnpm typecheck` and `pnpm check` pass.
- One harness run of a whole chapter through MCP (no API).

### P4 — Rewrite tone inside each style (M, during P3 or after)

**What:** per personality, turn the BANNED lists into "do this instead", cut examples to the two or three that show the
voice best, wrap them in `<example>`, and drop the "examples are shapes" block where it's no longer needed.

**Pros:** less example leakage, shorter prompts, clearer voice.

**Cons:** churn across five files. Ban lists were added after real outputs, so each removal needs checking.

**ROI: medium.**

**Verify:** P0 per mode.

### P5 — A custom narrator style (M, after P3) — the future feature

**What**
- `series.narrator_style` (text, ≤ 4 KB) plus mode `custom` in `validateMode`.
- The style's text replaces the `<style>` block, with house style optional (a checkbox, on by default).
- Sampling uses Witness's defaults.
- UI: the Narration settings card gets a "Write your own" choice with a textarea, a preview button that narrates one stored batch (harness or paid, the user's choice), and a "start from Ghost/Witness/…" button that copies a built-in style in.
- MCP: `update_series` accepts it.

**Pros:** the creator control the user wants; creators can match their own channel.

**Cons**
- A custom style can still ask for something the contract forbids (markdown, quotes everywhere). The contract wins by position and role, but the output must still be checked: `cleanNarrationText` already strips markup.
- Support burden: bad styles produce bad videos.

**ROI: high for the product, after P3.**

**Verify:** a check that a custom style reaches the prompt and a built-in one is unchanged; dark and light screenshots of the card.

### V1 — Vision hygiene (S, with P1)

**What:** the typos in `:139`, plus making rules `:135` and `:141` stop contradicting each other: "THIS FRAME" covers *finished* actions; direction comes from the neighbours. A wording change only, not plan 31 Part C's rewrite.

**Pros:** cheap; the physics rule becomes readable.

**Cons:** Part C shows that rewording this area can move errors around.

**ROI: high for the typos, unknown for the contradiction.** Measure the contradiction fix separately, or skip it.

**Verify:** `vision-compare.ts` on a COPY of the DB, ch29 and ch30, through a Claude subagent stand-in (no API), compared with the stored rows.

### V2 — Loosen naming: intro cards and captions count (S–M) — the user asked for this

**What**
- `panelVision.ts:79` and castResolve (`enrollment/prompts.ts`): a caption or card that names a person and sits on, or points at, a figure in the same panel counts as attribution.
- Shop, ship, place and product names stay refused.
- Vision may match an untagged face to an existing cast name when a card or caption names it.

**Pros**
- Fixes a whole class of hand corrections (15 panels on ch47 alone).
- Names flow into narration, cast and memory.

**Cons**
- Risk of false names from signs. The place and product refusal stays for that reason.

**ROI: very high.**

**Verify:** ch46 and ch47 replayed by a stand-in: Tertogan and the pirate lords are named, and no shop or ship becomes a person. ch29 and ch30 don't change for the worse.

### V3 — Look-ahead context — DROPPED by the user (2026-11-12): image cost is being cut, and no real gain is expected

**What:** each batch also gets the NEXT batch's first panel as a second CONTEXT image ("do not return"), so its last
panel has an "after". `planBatches` gains `next`, and `buildBatchParts` labels it.

**Not proposed: the previous batch's text output.** It needs batches to run in order, which costs up to 4× vision wall time and breaks the retry-after-fan-out design.

**Not proposed: more OCR text lines.** Plan 31 B measured net 0.

**Pros**
- Directly addresses physics and direction at batch edges (B-A 2).
- Concurrency untouched.

**Cons**
- +1 image per batch (≈ +1,070 tokens, about +15% vision cost on API runs).
- Gain unproven.
- The user asked for a *new* approach to fights; this is an edge-context fix, not a fight fix.

**ROI: medium, if P0-style measurement shows a gain.**

**Verify:** `vision-compare.ts` with and without, ch29 and ch30, blind judge on motion and contact calls at batch edges only.

### V4 — A text cast sheet for vision (S–M)

**What:** each batch gets the chapter's likely cast as text: name, one line from `character_notes`, and how to tell
them apart (hair, outfit). Text only, no reference images (images cost about 1,070 tokens each).

**Pros**
- Helps the fights' tiny-face problem (B-C 8) at text-token cost.
- Feeds the existing `#N` ladder.

**Cons**
- A wrong note spreads to every batch.
- Notes describe story, not looks, so a looks line may need writing first (castResolve could produce it).

**ROI: medium.**

**Verify:** ch29 and ch30 named-speaker agreement against `speaker_labels`.

### V5 — Vision system/data split (S, after P2)

**What:** `PANEL_VISION_SYSTEM` moves into `system`; batch parts get light labels. Confirm B-F 17 while there.

**Pros:** caching (the vision prefix is identical across 4 concurrent calls), consistency with narration.

**Cons:** none beyond P2's.

**ROI: medium** (cost on API runs).

**Verify:** vision-compare output matches the old prompt's within judge noise.

### V7 — Clean up OCR text (M) — no model

**What:** `ml/ppocr.ts` and `textOnly.ts` get three changes:
- a watermark filter (site names like asurascans.com);
- an SFX vs bubble split (facebubble's `bubble` box vs text outside any box);
- reading order inside a panel.

Measured with `pnpm eval:ocr-vision` (295 panels).

**Pros**
- Text-only panels read better today.
- It is the base the speaker offload and the cheaper vision model need (B-F 15).

**Cons:** heuristics need tuning per source site.

**ROI: high on the roadmap**, medium on today's video.

**Verify:** `eval:ocr-vision` share within 10% CER: 80% → target 90%.

### O1 — The other prompts (M, last)

**What:** thumbnail (32 KB), intro (14 KB), shorts (10 KB), castResolve (6 KB) and the memory prompt get the same pattern: contract in `system`, data in tags, task last, fewer "never" rules. Each is audited first and changed only where the audit finds a real conflict.

**Pros:** consistency; smaller prompts.

**Cons:** these run once per range or chapter, so the quality and cost gain is small. Several are freshly tuned (shorts S7, intro).

**ROI: low–medium.**

---

## ROI ranking

| Rank | Stage | Effort | Impact | Risk | Why here |
|---|---|---|---|---|---|
| 1 | P1 + V1 typos | S | Medium | Low | Real conflicts gone in an hour |
| 2 | V2 naming | S–M | High | Low–Med | The user asked; hand fixes on every intro-card chapter |
| 3 | P0 baseline | M | Enables all | None | Every later number comes from here |
| 4 | P3 contract split | L | High (product), ? (quality) | Med–High | The main ask; needs P0 and P2 |
| 5 | P2 system role | M | Medium | Medium | P3's enabler, plus caching |
| 6 | V7 OCR cleanup | M | Med (now), High (roadmap) | Low | No model, measurable |
| 7 | P5 custom style | M | High (product) | Medium | Only worth it after P3 |
| 8 | V4 cast sheet | S–M | Medium | Medium | Cheap identity help |
| 9 | V3 look-ahead | M | Unproven | Low | Measure before keeping |
| 10 | P4 tone rewrite | M | Medium | Medium | Fold into P3 where cheap |
| 11 | V5 vision split | S | Low–Med | Low | Rides on P2 |
| 12 | O1 other prompts | M | Low–Med | Low | Last |

## Order

```
P1 + V1(typos) ─► V2 ─► P0 ─► P2 ─► P3 (+P4 where cheap) ─► P5
                                 └► V5
V7 can run alongside any stage (local code only). V3 and V4 after P0, each measured, each kept only if it wins.
O1 last.
```

P1 goes before P0 because its edits fix plain bugs, not judgement calls. P0 then measures P1 against the
saved baselines as its first comparison.

## Not in this plan

- Fight-specific prompt rules or text-line batching (standing decision).
- Speaker offload to a local model and the cheaper vision model (plans 26 and 29, facebubble wishlist).
- The `text_only` detector class (training wishlist).
- Opening hook / cold-open structure (deferred separately).
