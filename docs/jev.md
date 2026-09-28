# Jev / TypeSafe "System One" — verified notes + where it fits naratorApp

Researched 2026-09-20 against the primary sources. Jev launched **2026-09-15**, which is
after the assistant's training cutoff — everything below was fetched, not recalled.

## What it actually is

A non-autoregressive model that **does not generate text**. You hand it a `state` plus a
map of typed `questions`; it returns typed answers with calibrated probabilities. That is
the whole API. It is a classifier/judge, not an LLM you can swap into `llmService.ts`.

Trained with RLCD (Reinforcement Learning for Calibrated Decisions): across many calls,
answers marked 90% confident are right ~90% of the time. No per-answer guarantee.

### Hard numbers

| | |
|---|---|
| Endpoint | `POST https://api.typesafe.ai/v1/systemone` |
| Auth | `TYPESAFE_API_KEY` env var (`sk-...`) |
| Latency | 70–500 ms end to end, most calls ~100 ms |
| Price | **$0.042 / M input tokens, output free** (~$0.0004/decision) |
| Context | ~64k total (state + all questions); ~32k for state + longest single question |
| Rate limit | 250k tok/s, 1,200 req/min (early access), `429` on exceed |
| Input | **Text only** — no images, audio, video |
| Model pin | `jev-1.13.0`; `jev-latest` drifts, pin it in production |
| SDKs | `npm i @typesafe-ai/sdk` (Node 20+), `pip install typesafe-sdk` |

### The three question types

- **`choice(instructions, criteria)`** — one of up to 255 named options. Returns
  `.choice`, `.confidence`, `.probabilities` (per option).
- **`score(instructions, criteria[])`** — 2–10 *ordered, described* levels. Returns a
  fractional `.score` (e.g. `1.035` = just past level 1) plus `.confidence`.
- **`noul(instructions)`** — returns a **probability 0.0–1.0**, not a boolean. The
  probability *is* the belief; there is no separate confidence field.

**Confidence ≠ probability.** Probability is the distribution; confidence is a statistic
summarizing how concentrated it is. Threshold by blast radius, not one global number —
docs suggest ~0.5 as an uncertainty floor, higher for costly actions.

```ts
import { choice, noul, score, TypeSafeClient } from '@typesafe-ai/sdk'

const client = new TypeSafeClient({ model: 'jev-1.13.0' })
const { answers } = await client.systemOne({
  state: { document: 'Charged twice. Please fix ASAP.' },
  questions: {
    category: choice('What is this ticket about?', {
      billing: 'Payment or subscription issues',
      technical: 'Bugs or integration problems',
      other: 'Anything else',
    }),
    urgent: noul('The message conveys urgency'),
  },
})
answers.category.choice        // "billing"
answers.category.confidence    // 0.92
answers.urgent.noul            // 0.87
```

### Speculative fan-out — the one pattern that matters

Questions run **in parallel against the same state**. Ten questions cost ten questions'
worth of tokens but almost no extra wall time. The docs' own benchmark: batching 13
questions was *12.2x cheaper and 10.0x faster* than 13 calls. **Never loop questions over
one state — always fan out.** (Looping over *different* states is still N calls.)

### Known failure modes (jev-1.13)

Do the work in code, let Jev judge:

- **Not a calculator.** Does not count reliably. Iterate in code, ask per item, sum in code.
- **Dates are text to it.** Ordering and duration are unreliable. Compare in code.
- **Hex/RGB/binary** read badly — convert to semantic names or buckets first.
- **Literal reading.** It answers what you wrote, not what you meant. Spell out boundary cases.
- **Indirection and double negatives** degrade accuracy. Ask directly, name state fields.
- **Large irrelevant state** lowers accuracy — filter before sending, don't dump the chapter.
- **No generation at all.** "Pick a card from the deck, don't ask it to name one." Turn
  extraction into bounded choice over candidates you produced.
- **No structural invariants** across questions — don't do arithmetic between two answers,
  don't carry a threshold from one question format to another.

### Corrections to the summary that prompted this

That writeup was directionally right but wrong on details worth knowing:
- `Noul` is **not** Boolean — it's a probability. Gating on `> 0.5` is your choice, not the API's.
- Pricing is per **million** input tokens, not "by the billion".
- `experimental_evaluate`, `TypeSafeClassifier` as the primary API — `TypeSafeClassifier`
  is the *LangChain wrapper* (`langchain-typesafe`), not the native SDK. We don't use
  LangChain for this; the native call is one POST.
- The 7-second Wikiracing claim traces to a Medium post, not a primary source. Unverified.

---

## Where this fits naratorApp

Text-only kills every vision/face idea outright: `features/vision`, `chunking`, and the
image half of `features/cast` cannot use Jev. What's left is judgment over text we
already have in the DB.

### 1. Narration quality gate — best fit, genuinely new capability

The two narration bugs from the last backlog round — panel misattribution (narration
drifting onto the wrong panel's subject) and a sentence template repeating 6x in a
chapter — were fixed by prompt changes but never verified, because verifying meant a
human reading a chapter end to end. Both are "check this text against that text", which is
what Jev does and what a generative LLM does expensively and unreliably. This turns the
unverified fix into a standing regression check.

State = the panel's vision description + its narration line (+ the previous 2 lines for
the repetition check). Fan out nouls in one call per panel:

```
subject_match   noul  "The narration describes the subject shown in this panel's description"
template_repeat noul  "This line reuses the sentence structure of the preceding lines"
continuity      noul  "This line contradicts a fact established in the previous lines"
```

Cost: ~300 tokens/panel → **~$0.0008 for a 60-panel chapter**, ~100 ms per panel run
concurrently. Cheap enough to run on every chapter, unlike a second Gemini pass — which
matters given the free-tier quota ceiling. Low-scoring panels get flagged for
`narrationRefresh.ts` rather than auto-rewritten; Jev can detect the problem, only the
narration model can fix it.

### 2. `ChooseTracks` — the seam is already cut

[musicPlan.ts:72](main/features/music/musicPlan.ts:72) exists for precisely this: "the
implementation this exists for is a single model call that sees the chapter's whole arc."
Swapping `chooseByRules` for a Jev chooser changes nothing about placement, crop, loop,
gain or fade.

Do **not** hand Jev the energy/duration numbers — it's bad at numbers and
`chooseByRules` already does that math correctly. Let the rules narrow to the pool, then
one `choice` per run over track *names/descriptions*, all runs fanned out in one call, so
the model sees the chapter's arc and avoids picking the same bed twice in a row. Keep
`chooseByRules` as fallback when confidence is low or the key is missing.

### 3. Worth considering later

- **`clipPlan.ts`** — `score` a panel's narration for "deserves screen time" to bias clip
  duration. Speculative; the current heuristic isn't visibly failing.
- **Re-rank cast name candidates** — the docs' re-rank cookbook (one noul per
  query/candidate pair, sort by probability) maps onto choosing among registry candidates,
  but only for the *text* half; `faceMatch.ts` already handles the embedding half.
- **Emotion tagging** — skip. Narration already returns `emotion` as a zod enum in the
  same call it was going to make anyway. No gain.

---

## Cast: can Jev classify characters?

Explored 2026-09-20 against the real flow in `features/cast/`.

### The part it cannot do

**Jev is text-only, so it cannot be the character classifier.** New-vs-existing here is a
question about *drawings*, and it is already owned by the face vector:
`matchAgainstGallery` → `triageFace(score, gap, MIN_GAP)` → `existing | new | defer`, with
`MIN_GAP = 0.15` tuned on a 42-face sweep. Jev cannot see the crop, the references, or the
centroid, and it is explicitly bad at reasoning over raw numbers — so feeding it
`s1=0.62 gap=0.09` would be strictly worse than the comparison already in
[faceVector.ts:129](main/features/cast/faceVector.ts:129).

Same for `verifySameCharacter`: "are these the same drawn character" is a vision question,
and castVerify.ts already calls it the one thing models are reliable at. Jev replaces
neither. Don't try.

### What it can do — revive a question the codebase already asked

This is not a new idea here. Node 1 of the narration graph used to emit
`new_characters: [{ name, panel_ids, note }]` alongside `chunks`, driven by a
`━━ NEW CAST ━━` prompt block, and `enrollFlaggedCharacters` hunted for a matching face
among the candidate panels. Last alive at `64d3075`; removed by `c9bd2d7`; tombstone at
[enrollment.ts:8](main/features/cast/enrollment.ts:8).

The block made the narration model check **four conditions** per candidate:

1. NOT already in the cast list — *"re-flagging a known character is the most common
   mistake here"*
2. The panels give a name, or a title the story uses as a name (*"the Duke"*, *"Master Hoyt"*)
3. They speak or act in a way the plot turns on, not scenery dialogue
4. Panels in THIS batch show them on screen, not merely mentioned in dialogue

Four independent booleans — **four nouls, evaluated in parallel against one state.** It was
a classifier bolted onto a generator: a prose model asked to run a four-condition
eligibility check in a JSON side-channel while also writing the narration.

It was removed because the **judge** was wrong, not because the question was. Name-first
meant the narrator invented a name from written panel notes with no face attached, and
enrolment then went looking for a face to justify it. Detector-first fixed that. But the
prompt's own claim — *"you are the only step that can judge this: you have the whole cast
list, story memory, and 20 panels at once"* — was correct about **where the signal lives**.
Nothing in the current flow reads it.

What the rewrite changed, condition by condition:

- **#4 is now free.** Detector-first guarantees on-screen presence structurally. This is the
  real win of the rewrite and Jev never has to ask it.
- **#1 is still broken, relocated.** "Re-flagging a known character" is the morgana-and-oz
  Martha bug. The rewrite moved that judgement from the narrator to `findByNameOrAlias`, a
  name-string lookup — it didn't fix it.
- **#3 was dropped entirely.** The old block capped enrolment: *"at most two or three
  entries per batch even in a chapter full of introductions. This list is a permanent
  registry, not a roll call: an entry is expensive to remove and quietly corrupts
  identification for every chapter after it."* `castEnrollStage` has no equivalent — it
  enrols any cluster it can name. `isDescriptor()` catches *"the shopkeeper"*, but a named
  one (*"Master Hoyt takes the order"*) walks straight in.

So the shape is: **keep detector-first, give conditions #1–#3 back to a judge that can
actually hold them.** Three nouls plus a significance score, one call per cluster, on the
`new` branch of `castEnrollStage` — never replacing the vector, only gating what reaches
the gallery.

Narration also marks introductions explicitly — *"a woman he had never seen before"* vs
*"the witch from the market returned"* — and `nameFaceFromNarration` discards that by
design: it gets the crop and is told, correctly, that it is *not* deciding novelty, only
labelling. A `score` over the cluster's narration recovers it:

```
noveltyInProse: score("How the narration treats this person", [
  "Introduced here for the first time — the prose presents them as new or unknown",
  "Mentioned without signalling either way",
  "Treated as already known — referred back to, or greeted as familiar",
])
```

The three-ordered-levels shape is the entity-alignment cookbook's, where thresholds fall
out of the level wording instead of being tuned (450 beer pairs → 8.9% merged, 11.1% to a
curator, 80% left alone).

This is aimed at the **morgana-and-oz failure class** documented at
[castVerify.ts:366](main/features/cast/castVerify.ts:366): three visibly different women
all came back `"Martha"`, because the namer is grounded in prose and the prose kept saying
Martha. Each cluster was internally coherent, so no vector check could catch it — the
merge happened *across* clusters, by name. If the prose reads as an introduction while
"Martha" is already enrolled, the name is being reused, the person is not.

**Two hard constraints on this signal:**

1. **It may only ever `defer`, never attach or create.** Narration is per *panel*, not per
   face — a three-face panel yields one narration for all three. The signal is real but
   noisy, and deferring is free (castId re-runs against a grown gallery; a wrong reference
   poisons the centroid permanently). Same asymmetry the rest of the file is built on.
2. It answers "is this person new to the story", not "is this face new to the gallery."
   Those diverge legitimately — a character enrolled from chapter 1 art is not new to the
   story when chapter 40 reintroduces them after a redesign.

### DEFERRED: the chapter-level novelty gate

Agreed in principle on 2026-09-20, parked until the current flow is stripped and measured.

One cheap text call at the top of `castEnrollStage`: *"does this chapter introduce anyone not
on this list?"* No → return, and the whole per-cluster vision path never runs.

Why it is not redundant with the vector, which was the first objection: `castEnrollStage`
only ever sees faces where `name IS NULL` — by construction the ones castId could not place.
"Unplaced" has two causes, *genuinely new person* and *known person at a bad angle, small,
or half-occluded*, and the vector cannot separate them — separating them is what it just
failed at. Narration can. So the gate buys information the vector structurally lacks, and
collapses N clusters × 1–2 vision calls into one call on a stable chapter.

A false "no" is safe in the direction this codebase already relies on: the character
reappears next chapter against a grown gallery. Missing costs a delay; a wrong reference
poisons a centroid permanently.

**Why it is parked, not dropped.** `tools/evals/morgana-ch1.json` now exists, so the current
flow's failure rate can be measured before anything is added to it. If the residual errors
are name-reuse ("narration says Martha for three different women"), the gate has earned
itself on evidence. If they are clustering or threshold problems, it would never have helped
and the hardening was the whole fix. Build it after the measurement, not before.

Open design question when it is built: narration text alone, or narration + vision text?
Vision already names who is in each panel, which is the stronger evidence.

### Description updates — the cleanest fit, and the other stated pain

"Does this description need updating" is text-in, decision-out, touches no identity, and is
safe to get wrong. Today `refreshCharacterDescriptions` sends the whole registry plus every
narration line to Gemini and asks it to rewrite; "was an update needed" is inferred from
whether the model bothered, and the no-op filter is an exact string compare
(`description === known.description.trim()`), which a paraphrase walks straight past.

Invert it — **Jev gates, the LLM writes.** Per character, fan out over that chapter's narration:

```
revealsRoleFact   noul  "The narration establishes something durable about this character:
                         a real name or title, job or rank, relationship, motive, or a
                         trait it demonstrates more than once"
contradictsStored noul  "The narration states something that conflicts with the stored Role"
plotBeatOnly      noul  "Everything new here is a momentary event, not a durable fact"
```

Only characters clearing the gate reach the generative call, which then sees 2 entries and
the lines that matter instead of 12 entries and the whole chapter — directly countering
Jev's own documented failure mode (*"accuracy falls as the state grows with content
unrelated to the decision"*), which applies just as much to Gemini. A second pass can
replace the string-compare no-op filter with *"the proposed Role states anything the stored
Role does not"*, catching semantic no-ops.

This preserves the existing prompt's hard rule that **Appearance is never rewritten from
narration** — Jev cannot see the art either, so it must only ever be asked about Role.

### Also worth it: shrink the registry before the naming call

`nameFaceFromNarration` sends the *entire* registry to Gemini for every unrecognised
cluster. At 30 characters that block is mostly noise. One Jev call, one noul per entry
("could the narration for these panels plausibly refer to this character"), keep the top
few. Cheaper and better for the vision call that follows.

### Not worth it

`isDescriptor()` — replacing a working synchronous regex with a network call is the wrong
direction. It already catches the listed cases.

### Cost

Per character: chapter narration + one description ≈ 2.3k tokens ≈ **$0.0001**. Prefer one
call *per character* over one call for the whole registry: 1,200 req/min and ~100 ms make
N calls affordable, and a per-character state keeps other characters' narration out of the
decision. Batching characters into one call saves money that was never the constraint and
spends accuracy that is.

## Implementation shape, when we do it

- **Don't route it through `llmService.ts`.** Provider-by-model-id assumes a chat model
  with `generate`/`generateParsed`. Jev's request and response are a different shape.
- **Start with `fetch`, not the SDK.** One POST with a JSON body; the SDK buys retry
  policy and types we can add later if it earns them. Nextron marks every dependency
  external, so a new runtime dep is a real risk (see the langchain-core trap in CLAUDE.md).
- **Lives in the feature that uses it** — `features/narration/` for the quality gate —
  until a third feature needs it, per the shared/ rule.
- **Model id and thresholds go in `core/config.ts`** next to the other env-backed knobs;
  the pinned `jev-1.13.0` and the confidence cut-offs are calibration, and calibration
  belongs in a reviewed file (same argument as `pacing.config.ts` / `music.config.ts`).
- **A `tools/checks/jev*.check.ts` can't call the API** (`pnpm check` forbids network/DB), so
  test the prompt-assembly and the threshold logic as pure functions and keep the HTTP
  call in a thin uncovered wrapper.

## Sources

- [Introducing System One Models & Jev — TypeSafe AI](https://typesafe.ai/blog/introducing-system-one-models-and-jev)
- [Docs index (llms.txt)](https://docs.typesafe.ai/llms.txt) · [JS SDK](https://docs.typesafe.ai/sdk/javascript) · [Confidence](https://docs.typesafe.ai/confidence.md) · [Model jaggedness: jev-1.13](https://docs.typesafe.ai/model-jaggedness/jev-1.13.md)
- [Fan-out pattern](https://docs.typesafe.ai/patterns/fan-out.md) · [Parallel questions cookbook](https://docs.typesafe.ai/cookbooks/parallel_questions.md) · [Re-ranking cookbook](https://docs.typesafe.ai/cookbooks/rerank_typesafe.md)
- [How to Use Jev — practical guide (dev.to)](https://dev.to/valyuai/how-to-use-jev-a-practical-guide-to-typesafes-system-one-model-g5e) · [Flavio Copes deep dive](https://flaviocopes.com/jev/)
- [LangChain: What Is Jev?](https://www.langchain.com/blog/building-a-harness-with-jev) · [The Register launch coverage](https://www.theregister.com/ai-and-ml/2026/09/16/typesafe-ai-debuts-model-for-machines-that-plays-doom/5296711)
- Agent skill for Claude Code: `claude plugin marketplace add typesafe-ai/skills` then `claude plugin install typesafe@typesafe-ai`
