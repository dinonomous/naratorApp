# Model selection: what we measured, and the ranking

Which model to use for which pipeline job, what each one actually costs, and the provider quirks that
decide whether a request works at all. Written from the vision and narration tests run 2026-09-28 to
2026-10-01 on two real chapters, with cost taken from what OpenRouter billed per call, never estimated.
It is the input for our own routing backend: the ranking tables say where to send a job, the
**Provider quirks** section says how to build the request.

**Snapshot warning.** Prices, model lists and rankings move weekly. Every price below is an OpenRouter
figure from 2026-09-30/10-01. Re-run the harness (see **Re-running**) before acting on a number older
than a month.

## Key files

| Path | What |
|---|---|
| `apps/desktop/main/shared/llm/reasoning.ts` | What `thinking: off` sends to OpenRouter and the step-down ladder (import-free) |
| `apps/desktop/tools/baselines/vision-ch37-*.json` | Vision baseline and every vision candidate's output, cost and call ledger |
| `apps/desktop/tools/baselines/narration-*.json` | The two narration baselines: inputs (panel facts, cast, memory) plus the text the app wrote |
| `apps/desktop/tools/baselines/narrate-prompts.json` | The exact narrate prompts the app builds for both chapters |
| `apps/desktop/tools/baselines/narrate-out/<chapter>/<model>/` | Each model's prose per batch plus `result.json` (billed cost, tokens, words vs budget) |
| `apps/desktop/tools/evals/vision-compare.ts` | Replays the vision batches against any OpenRouter model |
| `apps/desktop/tools/evals/narrate-compare.ts`, `narrate-prompts.ts`, `narrate-next.ts`, `narrateHarness.ts` | The narrate replay harness |
| `.claude/agents/narrator-writer.md` | Claude subagent (Sonnet, effort low) used as a free Claude data point |
| `docs/desktop/llm-and-settings.md` | How the desktop app resolves slots, providers and keys |

## What was tested

| Chapter | Series / mode | Panels | Used for |
|---|---|---|---|
| ch37 | The Mafia Nanny (Legacy), `witness` | 69 | vision baseline and narration baseline |
| ch1 | Return of the Mad Demon, `riot` | 119 | narration baseline |

- **Vision** replays the stage's 12 batches (6 panels plus the previous batch's last panel as image context)
  with the app's own prompt, schema, image encoding and cast tags. Input tokens matched the app's ledger
  exactly (123,688).
- **Narration** replays the app's real narrate prompts (per-mode temperature, 20-panel batches, each model's
  own continuity hint). It compares the **prose only**: the tag pass that splits prose across panels was not run.
- **Baselines are not ground truth.** Vision panel 44 has its two speakers swapped in the baseline (Luna had
  it right); panel 22's dialogue is stored as speakerless lines.

## Cross-cutting findings

1. **`thinking: off` is not "send nothing".** With no `reasoning` field a reasoning model thinks at its default
   level and bills it as output. Gemini 3.8 Flash on one vision batch: 1,542 of 2,562 output tokens. On the full
   vision chapter about 21k of 31k. On the narrate slot 21,400 output tokens bought about 1,333 tokens of prose:
   **94% hidden thinking** at "low".
2. **No single "off" value works everywhere** (measured per model, OpenRouter, 2026-10-01):

   | Model | `effort: none` | `effort: minimal` | Note |
   |---|---|---|---|
   | Gemini 3.8 Flash, Gemini 3.5 Flash-Lite, GLM-5.3 (and Flash) | HTTP 400 "Reasoning is mandatory" | accepted, ~0 reasoning on real prompts | `minimal` is the floor |
   | Kimi K2.5, Kimi K3, Qwen3.8 27B, DeepSeek V4.1 Flash, GPT-6 Luna, GPT-6 Sol, Claude Haiku 4.5, Claude Sonnet 5 | accepted, 0 reasoning | accepted | true off |
   | Claude Haiku 4.5 | 0 reasoning | **329 reasoning tokens** | `minimal` turns thinking ON for Claude |
   | Gemma 3 (no `reasoning` parameter) | 404 | 404 | send no `reasoning` field |

   So: ask for `none`; on "mandatory" step down to `minimal`; if the model has no `reasoning` parameter send
   none. Remember the answer per model. `minimal` is **not** a safe default. It is not a guarantee of zero
   either: Gemini 3.8 at `minimal` still spent 485 tokens on a hard toy prompt while spending 0 on all 12
   real vision batches.
3. **Some models reject `temperature`** (Claude Sonnet 5, GPT-6 Sol, GPT-6 Luna). With
   `provider.require_parameters: true`, OpenRouter answers **404 "No endpoints found that can handle the
   requested parameters"**. That is the *same* message it gives for an unsupported `reasoning` parameter, so when
   you see it, **drop sampling first**, then reasoning. Doing it the other way round silently ran GPT-6 Sol with
   default thinking on (7,247 hidden tokens on one chapter).
4. **Narration cost is input-dominated.** A narrate call is about 10-14k input tokens (series context, cast,
   memory, prior panels, facts) for 250-300 words of output. Caching is provider-dependent: Kimi served 58% from
   cache, MiMo 31-50%, GLM-5.3 19-29%, GPT-6 Sol **0%**. Output price matters less than input price and cache
   behaviour.
5. **Length control is a product constraint, not style.** The prompt asks for 13 words per panel, and a panel
   stays on screen as long as its line takes to speak, so words drive video length and TTS cost. A model that
   writes 64% over budget makes a 5-minute video 8 minutes.
6. **Vision errors propagate.** A speaker swap in the vision facts corrupts the scene and continuity text the
   narrator reads (Luna on panel 8 wrote the plan as Angelini's and the rejection as Valentine's, backwards).
   Attribution accuracy is the vision metric that matters.

## Vision (panel facts)

Mafia ch37, 69 panels, 123,688 input tokens. Cost is billed by the API.

| Setup | Output tokens | Billed | Wall | Verdict |
|---|---|---|---|---|
| Gemini 3.8 Flash, default thinking (what the app sent as "off") | 31,326 | $0.2102 | ~51s | reference |
| **Gemini 3.8 Flash, `reasoning: minimal`** | 10,289 (0 reasoning) | **$0.1313** | 26s | **matches the reference** |
| GPT-6 Luna (default thinking) | 31,634 (22,465 reasoning) | $0.0325 | 87s | rejected: speaker swaps |
| Qwen3.8 27B (3 batches only) | 21,930 (17,771 reasoning) | $0.0837 vs Gemini-minimal $0.0340 on the same 3 batches | ~82s per call | rejected: cost, slow |

Quality evidence, checked against the actual panel images:

- **Gemini minimal vs reference:** 120 of 123 shared dialogue lines had the same speaker (97.6%). The real
  differences were small: panel 25 "Off-panel" where the tail points off-frame (correct by the tail rule),
  panel 66 a guessed name where "Off-panel" is right, and the same swap as the reference on panel 44.
- **Luna:** 88 of 115 (76.5%). Swapped speakers in two-person exchanges on panels 8, 49, 50, 52, 59; said a
  wrist grip was "not clearly touching" on panel 59, losing the beat the panel exists for. It was right on
  panel 44. Tested at its default thinking only; `none` on real vision was not tried.
- **Qwen3.8 27B:** 37 of 38 lines found, 34 of 37 with the right speaker. Accurate, but it lists clothing,
  which the prompt forbids.

### Ranking: vision

| Rank | Model | Setting | ch37 cost | Status |
|---|---|---|---|---|
| 1 | `google/gemini-3.8-flash` | reasoning `minimal` | $0.131 | **Use.** Measured, image-checked |
| 2 | `google/gemini-3.8-flash` | default thinking | $0.210 | Same quality, 60% dearer. Avoid |
| 3 | `qwen/qwen3.8-27b` | default | only 3 batches run: $0.0837 (Gemini-minimal: $0.0340 on the same 3) | Accurate, but dear and slow. Avoid |
| 4 | `openai/gpt-6-luna` | default | $0.033 | Cheapest, but attribution errors. Not for vision |

Untested: Gemini 3.7 Flash (same price; Roboflow's vision eval ranks it just above 3.8), Gemini 3.5
Flash-Lite, GPT-6 Luna with thinking off.

Whole chapter billed (ch37): $0.3023 before the fix, about $0.2232 after (vision $0.1313, narration
$0.0718 + $0.0185, cast resolve $0.0016).

## Narration (prose)

### Measured results

Budget is 13 words per panel: 897 words for ch37, 1,547 for RIOT ch1. Cost is billed.

| Model (setting) | ch37 words | ch37 billed | RIOT words | RIOT billed | Hidden thinking |
|---|---|---|---|---|---|
| Kimi K2.5 `:nitro`, thinking low (current) | 951 (+6%) | $0.0718 | n/a | n/a | ~94% of output |
| DeepSeek V4 Flash 0731 (old RIOT baseline) | n/a | n/a | 2,154 (+39%) | not recorded | 80k output tokens over 12 calls |
| Gemini 3.5 Flash v3 (old RIOT baseline, Aug 22) | n/a | n/a | 963 (-38%) | not recorded | little (8.5k output tokens in all) |
| Xiaomi MiMo V2.6 Pro (off) | 1,471 (+64%) | $0.0116 | 2,200 (+42%) | $0.0264 | 0 |
| Z.ai GLM-5.3 (`minimal`) | 1,204 (+34%) | $0.0550 | 1,760 (+14%) | $0.1153 | 21 / 437 tokens |
| GPT-6 Sol (off) | 984 (+10%) | $0.1245 | 1,540 (0%) | $0.2157 | 0 |
| GPT-6 Sol, thinking on by mistake | 949 (+6%) | $0.1467 | 1,463 (-5%) | $0.2883 | 2,269 / 7,247 |
| Claude Sonnet subagent (free, effort low) | 1,216 (+36%) | free | 1,624 (+5%) | free | n/a |

Cost per panel: MiMo $0.0002, GLM-5.3 $0.0008-0.0010, Kimi K2.5 (current) $0.0010, GPT-6 Sol $0.0018.
Latency for a whole chapter: GLM-5.3 13-22s, Sol 28-45s, MiMo 56-128s, Kimi ~410s.

### What the writing looked like

Read by the tester on two batches per chapter (Mafia batch 2, RIOT batch 1). **Tentative**; a blind read
across more batches has not been done.

- **MiMo V2.6 Pro:** strongest riot voice (deadpan similes, one-line paragraphs, a punchline), natural witness
  prose; overlong, so it keeps more dialogue detail than budgeted.
- **GLM-5.3:** good voice and humour; adds interpretive asides that are not in the facts ("the underboss he
  keeps swearing he'll become"); fast.
- **GPT-6 Sol:** accurate and tight, the most length-faithful, the flattest voice; flattened a joke on RIOT.
- **Claude Sonnet (subagent):** the best balance of voice and fidelity; clean and near budget on RIOT.
  It could not use the mode's temperature and read the long instruction header only on batch 1.
- **Kimi K2.5 baseline:** the most literal and compressed; consistent length.
- **DeepSeek V4 Flash (old RIOT text):** verbose and repetitive (the same beat restated three times).

### Ranking: narration

Ordered by value for our job (voice, fidelity to the facts, length control, cost per panel, latency). Evidence
level in the last column.

| Rank | Model | Setting | Cost (ch37 / RIOT) | Evidence |
|---|---|---|---|---|
| 1 | `z-ai/glm-5.3` | `minimal` | $0.055 / $0.115 | Measured (paid), 2 batches read |
| 2 | `xiaomi/mimo-v2.6-pro` | off | $0.012 / $0.026 | Measured (paid), 2 batches read; length overshoot is the open problem |
| 3 | `openai/gpt-6-sol` | off, no temperature | $0.124 / $0.216 | Measured (paid). Accurate and on length, but dear and flat |
| 4 | `moonshotai/kimi-k2.5` | thinking low (current) | $0.072 / n/a | Measured. 94% hidden thinking, ~82s per call |
| 5 | `deepseek/deepseek-v4-flash-0731` | old RIOT baseline | n/a | Text repeats itself |
| ref | Claude Sonnet | effort low | free here; via the API roughly $0.10 / $0.18 at list price with no caching (unmeasured) | Quality reference, best balance |

**Pending, not yet measured** (likely to reorder the table):
- **Kimi K2.5 with thinking off** on these prompts: estimated about $0.02-0.03 per chapter at list price with no
  caching (an estimate, not a measurement), and it keeps the length discipline. This is the control that decides whether a model switch is needed at all.
- Kimi K2.6 (off, about $0.03 est. at list price, no caching), Kimi K3 (about $0.10-0.15 est., over budget), Claude Sonnet 5 through the API,
  Muse Spark 1.1, DeepSeek V4 Pro.

### Public benchmark evidence (context only)

Neither benchmark tests panel-recap narration, so they shortlisted candidates and do not decide anything.

- lechmazur creative story-writing (2026-09-26, 56 models): Kimi K2.5 Thinking -1.07, K2.6 0.10, K3 2.45,
  GLM-5.3 (max) 3.03, MiMo V2.6 Pro (thinking) 1.59, Muse Spark 1.1 0.77, DeepSeek V4 Pro 0.55.
- EQ-Bench Creative Writing v3 (two snapshots that are not comparable with each other): Kimi K2.5 1593, K2.6
  1715-1782, K3 2071, Sonnet 4.6 1968, Muse Spark 1.1 1916, DeepSeek V4 Pro 1553-1570, GPT-6 Sol 2125.
- Many entries are high-reasoning runs, so they can overstate what a thinking-off model does.

## Provider quirks for the routing backend

| Model | Sampling params | Thinking off | Caching seen | Other |
|---|---|---|---|---|
| Gemini 3.8 Flash | temperature ok | `minimal` (none refused) | none on vision | vision: pin hosts that enforce `structured_outputs` |
| GLM-5.3 | temperature + top_p ok | `minimal` (none refused) | partial | still spends a few hundred reasoning tokens on long chapters |
| MiMo V2.6 Pro | temperature ok | `none` | partial (~$0.004/M cached) | long output without a hard cap |
| Kimi K2.5 / K3 | temperature ok | `none` | good on Kimi K2.5 (58%) | `:nitro` routes to a dearer, faster host (billed ~17% over list) |
| GPT-6 Sol / Luna | **rejects temperature** | `none` | none seen | drop sampling first on a 404 |
| Claude Sonnet 5 | **rejects temperature** | `none` | untested | same 404 ambiguity |
| Qwen3.8 27B | temperature ok | `none` accepted | n/a | reasons heavily by default; slow |

Request rules that follow:

1. Send `temperature`/`top_p` only to models that accept them; on the ambiguous 404, retry without sampling
   before touching `reasoning`.
2. Walk the thinking ladder per model and cache the result (`none`, then `minimal`, then omit).
3. Keep `provider.require_parameters: true` for structured calls, but remember it turns every unsupported
   parameter into a 404.
4. Record reasoning tokens per call. The desktop ledger (`llm_calls`) does not store them today, which is why
   the ~21k hidden tokens on the first vision chapter had to be inferred by subtraction.
5. Cap output length for narrate (`max_tokens`) on models that overshoot the word budget.

## Re-running

Needs `OPENROUTER_API_KEY` in the environment and the desktop dev database (the tools read it read-only).
Run under plain Node: `sharp` segfaults under Electron-as-node.

```bash
cd apps/desktop
pnpm exec tsc -p tools/evals/tsconfig.json

# vision: one candidate over the 12 batches
node node_modules/.cache/evals/tools/evals/vision-compare.js --label NAME --model PROVIDER/MODEL --reasoning minimal

# narration: rebuild prompts once, then run a model per chapter
node node_modules/.cache/evals/tools/evals/narrate-prompts.js
node node_modules/.cache/evals/tools/evals/narrate-compare.js --chapter mafia-nanny-ch37-witness --label NAME --model PROVIDER/MODEL
```

For a free Claude data point, run the `narrator-writer` subagent per chapter; it fetches each prompt with
`narrate-next.js` so its continuity hint is built from its own earlier batches.

## Known limits of these results

- Two chapters, one run per model, temperature-sampled, so a rerun will differ.
- Quality judgments are one reader on a few batches; speaker attribution was checked against the images on about
  ten vision panels. There is no blind panel and no automatic quality score.
- The narrate replay rebuilds story memory from saved state: chapter summaries 34-36 and the ch36 tail are exact,
  the running summary is the post-ch37 one. The old RIOT texts were written with older prompts and vision facts
  that were not saved, so compare models with each other, not with those texts.
- The Gemini RIOT baseline is an earlier snapshot; the RIOT text currently in the app database is DeepSeek V4
  Flash 0731 with MiniMax M3 vision.
- Total spent on the paid narration tests: about $1.0, of which about $0.43 was a GPT-6 Sol run made with
  thinking accidentally on (kept in `gpt-6-sol-thinking-ON-flawed/` for reference).
