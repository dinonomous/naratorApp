# LLM and settings

How the app decides which model runs each stage (slots, keys, secrets), how it calls providers (`LLMService` for chat; `remoteCall` for plain-HTTP vendor calls), and how every call is booked into the `llm_calls` ledger that the Usage page reads.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/shared/settings/slots.ts` | THE slot table: purpose, needs, allowed providers, default thinking. Import-free (the renderer value-imports it) |
| `apps/desktop/main/shared/settings/index.ts` | `getModelChoice`, `getApiKey`, `setApiKey`, `settingsForUi`, `setAccountGate` |
| `apps/desktop/main/shared/settings/secrets.ts` | `safeStorage` seal/open. The only electron import in settings |
| `apps/desktop/main/shared/db/repository/appSettings.ts` | Key/value access to `app_settings` |
| `apps/desktop/main/shared/llm/llmService.ts` | `LLMService`: provider clients, retry loop, structured-output paths |
| `apps/desktop/main/shared/llm/cooldown.ts` | Shared 429 window per `LLMService` |
| `apps/desktop/main/shared/llm/jsonExtract.ts` | Finds and validates a JSON object in a chatty reply |
| `apps/desktop/main/shared/llm/openrouterRouting.ts` | Pins OpenRouter routing to hosts that enforce `structured_outputs` |
| `apps/desktop/main/shared/llm/usageTracker.ts` | `TokenUsageCallbackHandler`, `recordUsage`, `withUsageScope`, and the call trace writer |
| `apps/desktop/main/shared/llm/callTrace.ts` | Pure: the trace file per chapter and the line format (`NARATOR_TRACE_LLM`) |
| `apps/desktop/main/shared/remote/` | `remoteCall`: the one transport for plain-HTTP vendor calls (`call.ts` electron-free, `errors.ts`, `providers.ts`, `index.ts` wiring) |
| `apps/desktop/main/shared/llm/imageEncoding.ts` | Image to downscaled base64 data URL for vision calls |
| `apps/desktop/main/shared/db/repository/llmCalls.ts` | Ledger writes and the Usage page's aggregate queries |
| `apps/desktop/main/features/settings/router.ts` | `settings.*` tRPC procedures |
| `apps/desktop/main/features/settings/modelCatalog.ts` | Per-provider model lists (cached promise per session) |
| `apps/desktop/main/features/settings/catalogParse.ts` | Pure parsers for the three catalog reply shapes |
| `apps/desktop/main/features/usage/router.ts` | `usage.summary`, `usage.calls` (read side of the ledger) |
| `apps/desktop/main/features/thumbnail/openrouterImage.ts` | Image generation over `remoteCall` |
| `apps/desktop/main/core/config.ts` | Provider base URLs, Sarvam and retry knobs ([Configuration](configuration.md)) |

## Settings model

Provider, model, thinking level and API key are **rows in `app_settings`, not env vars**. There is deliberately no `.env` fallback: one source of truth, and an unset slot or key throws a `SettingsError` naming the Settings row to fix, so a stage fails before its first paid call.

| `app_settings` key | Value |
|---|---|
| `model.<slot>` | JSON `{ provider, model, thinking }` |
| `apiKey.<provider>` | JSON `{ value, encrypted }` (a `StoredSecret`) |

Values are read on every call (no cache), so a change applies from the next stage without a restart. A model instance resolves its choice **at construction** (`new LLMService({ slot })`), so a change mid-stage does not affect calls already built.

### Slots

Four slots, split by what the model must be able to *do*, not by which stage calls it. Several stages share one.

| Slot | Runs | Needs | Providers | Default thinking |
|---|---|---|---|---|
| `vision` | Reads each panel; writes the thumbnail prompt from panel crops | image input, structured | gemini, openrouter, opencode | off |
| `general` | Tag pass, story memory, outro, cast resolve, thumbnail hook | structured | all providers | low |
| `narrate` | The narration prose | nothing | all providers | off |
| `thumbnailImage` | Thumbnail art | image output | openrouter only | none (no thinking setting) |

Thinking levels: `off | low | medium | high`. Reasons recorded in `slots.ts`: `narrate` defaults to off because it is the slot most likely to run a creative finetune, and most do not implement `reasoning` (OpenRouter's `require_parameters` then filters out every host); `general` must not be a "lite" tier (a lite model skipped a range's peak in the thumbnail hook ranking); cast resolve overrides its slot's thinking to off (a capped budget cut its answers short). `settings.setModel` rejects a provider a slot does not allow (`isProviderAllowed`), and the renderer uses `unmetNeeds()` to grey out models that fail a slot's requirements. Both sides judge from the same file.

### Secrets (`secrets.ts`)

`safeStorage` encrypts with the OS keychain (Keychain, DPAPI, libsecret/kwallet). On Linux with no keyring it falls back to the `basic_text` backend (a hardcoded password) while still reporting itself "available", so that backend counts as **not encrypted** here: the key is stored as plaintext and Settings says so. `getApiKey` distinguishes "no key" from "key saved under a keyring this session cannot open" (another OS user, reset keyring) and tells the user to re-enter it. The refresh token for sign-in uses the same `sealSecret`/`openSecret` ([Account](account-and-telemetry.md)).

Keys go **in** through `settings.setApiKey` and never come back out: `settingsForUi()` reduces each to `{ set, encrypted, last4, unreadable }`.

### `getApiKey` and the account gate

`getApiKey(provider)` calls `accountGate()` first. `main.ts` injects `requireAccountForPaidCall` via `setAccountGate` (`shared/` cannot import `features/account`). Because every paid call reads a key, this one line gates every paid path (LangChain models, thumbnail image, Sarvam TTS, even the Gemini model-list fetch). Details of what the gate allows are in [Account and telemetry](account-and-telemetry.md).

## `LLMService`

```
new LLMService({ slot, thinking?, temperature?, label?, signal? })
  ├─ getModelChoice(slot)  +  getApiKey(provider)   (both throw SettingsError; before any work)
  └─ builds ONE client:
       gemini      ChatGoogleGenerativeAI (native structured output)
       openrouter  ChatOpenAI, baseURL OPENROUTER_BASE_URL
       sarvam      ChatOpenAI, baseURL SARVAM_BASE_URL
       opencode    ChatOpenAI, baseURL OPENCODE_BASE_URL (OpenCode Go)
```

Methods: `generate(prompt)`, `generateWithContent(parts)`, `generateParsed(prompt, zodSchema, {accept})`, `generateParsedWithContent(parts, schema, {accept})`. `signal` cancels between attempts (`'cancelled'` error). `label` names the caller in the ledger (defaults to the slot name).

Every call also takes an optional `system` (second argument `{ system }` on the text calls, a field of the options on the structured ones). It is sent as a `SystemMessage` ahead of the prompt (schema-in-prompt puts its OUTPUT SHAPE on the human message; the repair call never carries it), and the agent harness reads it first as its own block. Gemini direct sends it as a real `systemInstruction` (the installed `@langchain/google-genai` 2.2.0 defaults to that; its `convertSystemMessageToHumanContent` field is never set by the constructor, so we do not pass it). The vision stage passes `PANEL_VISION_SYSTEM` this way.

### Retry loop (`callWithRetry`)

Two budgets, kept separate:

| Budget | Config | Applies to |
|---|---|---|
| Transport failures | `pipelineMaxRetries` (3, fixed) | timeouts, 5xx; sleeps 2 s (1 s for validation errors) |
| Rate limits | `RATE_LIMIT_RETRIES` (default 6) | `429` / `RESOURCE_EXHAUSTED` |

A 429 does not sleep locally. It **trips the instance-wide `Cooldown`** (`cooldown.ts`), a single "do not send before" time; every concurrent call on that `LLMService` waits out the same window (plus up to 1 s of jitter, so wake-ups spread). A later, shorter hint never cuts a running window short. The wait comes from the provider's `retry in Xs` text (+1 s), else 15 s. The cooldown is per instance, so two stages on the same key do not share it (code comment: a module-level map would be the upgrade).

### Structured output

Three mechanisms, and OpenRouter models pick and choose, so the service adapts:

1. **Native** (`withStructuredOutput(..., { includeRaw: true })`): Gemini uses its own; OpenAI-compatible providers use `method: 'jsonSchema'` (creative finetunes usually reject `tools` but accept `response_format`). `includeRaw` makes a validation failure come back as `parsed: null` instead of throwing (the code re-verified this against `@langchain/core@1.2.9`'s runtime fallback, not its `.d.ts`).
2. **Salvage and repair.** On a null parse it first tries `extractJson` (free: the answer is often behind a markdown fence or a reasoning preamble), then one cheap **text-only repair call** carrying what was wrong, the schema, and the model's own output (echo capped at 2,000 chars). No images or original prompt are resent. Not retried: a failed repair falls to the next attempt.
3. **Schema-in-prompt** (`schemaInPrompt`): the schema is appended to the prompt as JSON and the text parsed back. Entered when the provider refuses `response_format`/`json_schema`/tools (`isSchemaUnsupported`) or accepts it then never returns matching output (`isSchemaIgnored`, matched on the `zod validation error` message). Sticky for the instance. Gemini never falls back (it must keep throwing its own errors).

`STRUCTURED_VALIDATION_ATTEMPTS` (default 2) bounds schema retries separately from transport retries: re-sending a schema failure mostly re-buys the same answer, and each retry can cost a whole image batch.

`accept(value)` is a caller predicate run after the schema passes. A schema constrains shape, not substance (`{"panels": []}` is legal), and without `accept` an empty answer counts as success and silently skips the fallback that would produce the real one. Callers that know what "non-empty" means pass it.

An empty result is reported to the repair prompt as an *emptiness* problem, not a shape problem, because the fix differs.

### OpenRouter specifics

- `provider.require_parameters: true` and `usage.include: true` (so the billed `cost` is returned and recorded). `reasoning.effort` is sent only when thinking is not off: reasoning models default to an unbounded budget (one narration batch spent ~18k output tokens on reasoning for ~400 words).
- **Routing pin** (`openrouterRouting.ts`): OpenRouter fans one model id across hosts that do not share capabilities (`minimax-m3` has 13 hosts, 5 with `structured_outputs`). `require_parameters` matches on the *name* `response_format`, which broken hosts advertise while ignoring the schema, so `provider.only` is set to hosts whose endpoint lists `structured_outputs`, read from `/models/<id>/endpoints` (one lookup per model per launch, cached as a promise). `OPENROUTER_DENY_PROVIDERS` (default `modelrun`, a host verified to return 6-token empty results on image+schema requests) is filtered out here, and `OPENROUTER_PREFER_PROVIDERS` becomes `provider.order` (a per-host prompt cache never warms if a model load-balances forever). If no host qualifies it leaves routing unpinned. The pin is applied lazily on the first structured call by **mutating `modelKwargs` in place** on both the outer and the internal `completions` model, since rebinding only the outer one would silently keep the old routing.
- Only `generate` and structured calls pin routing; `generateWithContent` does not.
- Image generation (`thumbnailImage`) is not an `LLMService` at all: `openrouterImage.ts` posts to `POST /api/v1/images` through `remoteCall`, which books it.

### Sarvam specifics

Sarvam's chat API is OpenAI-compatible, so it reuses `ChatOpenAI` with `baseURL=https://api.sarvam.ai/v1` (no JS LangChain package exists). Quirks, all encoded in `llmService.ts`/`config.ts`:

- **Text-only.** `sarvam-105b` takes no images, and "Sarvam Vision" is a document-OCR job API, not a VLM. That is why `vision` and the thumbnail prompt do not offer Sarvam, and why the image slots exclude it.
- **Reasoning is always on and cannot be disabled**, so `reasoning_effort` (top-level, not OpenRouter's nested `reasoning.effort`) and `maxTokens` are sent on **every** request. Unset, a two-field schema call burns the whole 2,048-token default on reasoning and returns `content: null`, which surfaces as a schema-ignored failure. `SARVAM_REASONING_EFFORT` accepts only `low|medium|high`; a slot's thinking overrides it.
- `SARVAM_MAX_TOKENS` default 96,000: the cap covers reasoning plus answer and is shared with the prompt (`prompt + max_tokens <= 128000`), so 128000 itself is never valid. A batch that hits the cap comes back empty, not short.
- `SARVAM_TIMEOUT_MS` default 300,000: unbounded, one hung request stalled a chapter for 82 minutes; a legitimate batch measured 277 s.
- No `provider` routing applies (it serves its own model). Latency is high (~17 s for a trivial structured call at `low`).
- The Sarvam TTS engine (`features/tts/engines/sarvam/engine.ts`) goes through `remoteCall`, which reads the same key, and is a separate, paid, per-character call ([TTS](stages/tts.md)).

### OpenCode Go specifics

OpenCode Go's Chat Completions API is OpenAI-compatible, so it uses `ChatOpenAI` with `baseURL=https://opencode.ai/inference/go/openai/v1` and the personal Go API key from the OpenCode Console (not the OpenCode OAuth session token). Every request sends a stable per-instance `x-opencode-session` header and a Narator user agent. Thinking maps to top-level `reasoning_effort`, omitted for `thinking: off`; the app's low/medium/high levels map directly. It is OpenAI-compatible for structured output, so it joins the `jsonSchema` + schema-in-prompt fallback path, with no OpenRouter host-routing pin. `thumbnailImage` stays OpenRouter-only because Go exposes no image-output models; free OpenCode models are only available inside OpenCode, so only paid Go models are usable through the API.

### Gemini specifics

`ChatGoogleGenerativeAI`. Thinking is honoured only for `gemini-3*` models (`thinkingConfig.thinkingLevel`). Reply `content` may be an array of blocks with `thinking`/`thought` parts, which `messageContentToText` drops.

What does **not** carry across providers: `thinkingConfig` is Gemini-only; `withStructuredOutput` needs tool-calling or `json_schema`, which most creative finetunes lack (they take the schema-in-prompt path).

## Online vendors over HTTP (`shared/remote`)

Plan 20. Every plain-HTTP call to an online vendor (image generation, speech, the speech-model catalog) goes through `remoteCall`. LangChain chat stays on `LLMService`, whose retry ladder is chat-specific; the two share the vendor list (`slots.ts` `PROVIDERS`), the keys and `Cooldown`. `PROVIDERS` is every vendor with a key in Settings → Providers; `LLM_PROVIDERS` is the subset that serves models to the slots, so a speech-only vendor (ElevenLabs) gets a key row and is never offered as a model.

- **Key and gate:** `getApiKey(provider)`, so the sign-in gate for paid calls applies. A missing key throws before anything is sent and is not booked.
- **Timeout** per vendor (`providers.ts`: OpenRouter 180 s, Sarvam `SARVAM_TIMEOUT_MS`), merged with the caller's Stop signal.
- **Retries** on 408/425/429/5xx and network errors, up to 3 attempts with jittered backoff, honouring `Retry-After` (capped at 120 s). A 429 trips **one cooldown per vendor**, so parallel calls back off together instead of each spending a retry.
- **Typed failures:** `RemoteError` with `kind` `auth | quota | rate | bad_request | server | network | timeout` and the vendor's own message. TTS uses the kind: `auth` / `quota` stop the stage, `bad_request` is not retried.
- **One ledger row per call** (success or final failure) when the request carries `usage`; cost only when the vendor reports it. A Stop is the user's choice and is not booked.

`call.ts` takes its dependencies (fetch, key store, ledger, sleep, clock) injected, so `tools/checks/remoteCall.check.ts` runs it with stubs; `index.ts` wires the real ones. A new online capability is a port in its feature plus adapters on `remoteCall`, never its own fetch loop.

## Model catalog (Settings pickers)

`features/settings/modelCatalog.ts` fetches each provider's model list once per session, cached as a **promise** (the cache and the dedupe in one; a failure is not cached; saving or clearing a key calls `forgetCatalog`).

| Provider | Endpoint | Notes |
|---|---|---|
| OpenRouter | `GET <base>/models?output_modalities=all` | The plain listing **omits image models** (458 vs 628 verified); `all` returns them. `structured` = supports `structured_outputs` or `response_format` |
| Sarvam | `GET <base>/models` | Public, ids only; all text-only, structured |
| OpenCode Go | `GET https://opencode.ai/inference/go/v1/models` | Public; only `type: chat` models kept, bare Go ids; image and `structured_output` flags from its metadata |
| Gemini | `GET generativelanguage.googleapis.com/v1beta/models` (paged) | Needs the key (sent as `x-goog-api-key`, not `?key=`, so it stays out of logs), so loading the list *is* the key check. Only `generateContent` models kept |

`catalogParse.ts` holds the pure parsers (relative import of `slots.ts` so `apps/desktop/tools/checks/modelCatalog.check.ts` can run it).

## Usage ledger

Every model call writes one `llm_calls` row. It is a **ledger with no FKs**: deleting a chapter must not erase what it cost; `(series_slug, chapter_number)` still reads after the chapter is gone.

- `TokenUsageCallbackHandler` is attached to each LangChain client at construction, so every current and future `generate*()` call is counted with zero code at the call site (LangChain's callback manager propagates through `.invoke()` and `.withStructuredOutput()`). It records tokens, cached tokens (the prompt-cache read, worth its own field because ~94% of a narration prompt is a byte-identical prefix), the serving OpenRouter host (`response_metadata.provider`), reported cost (`shared/llm/reportedCost.ts`: OpenRouter's `usage.cost`; OpenCode Go's `usage.opencode.allowance` plus any balance `usage.cost`), latency, and the error text. OpenCode Go's allowance meters (`GET /inference/go/v1/usage`) are shown live on the Usage page via `usage.opencodeAllowance`.
- `recordUsage()` is the one sink: it logs a `[llm-usage]` line and inserts the row (wrapped in try/catch: bookkeeping must never fail the generation it describes). Plain-HTTP vendor calls are booked by `remoteCall`. That is the whole contract for a new provider.
- **Attribution never comes from call sites.** Whoever starts work wraps it in `withUsageScope({ seriesSlug, chapterNumber, stage }, fn)` (an `AsyncLocalStorage`): `pipeline/run.ts` for every stage, and one-off tRPC paths (outro, cast resolve, thumbnail). The handler captures the scope at construction, because LangChain may run handlers from a background queue that lost the async context. So construct the `LLMService` *inside* the scoped work.
- **Cost is only what the provider bills back** (OpenRouter's `usage.cost`). Never estimated: `cost_usd` is null for "unknown", not `$0`.
- Online TTS (Sarvam, OpenRouter speech) is booked through `remoteCall` (label `tts:speech`). OpenRouter speech and Sarvam report no cost, so those rows count calls, not dollars.
- **Call trace** (developer, `NARATOR_TRACE_LLM=1`): `recordUsage` also appends the call's full prompt and response to `userData/traces/<series>/ch<NNN>.jsonl` (`series.jsonl` outside a chapter), one JSON line per call carrying its `llm_calls` id, images written as their size. Off by default because prompts hold the chapter's text. `insertLlmCall` returns the row id for this.

The `usage` router is the read side: `usage.summary({ days })` (totals plus by model, task label, chapter) and `usage.calls({ days, chapter, limit, offset })` (paged rows). `days` omitted means all time. The telemetry uploader reads the same table by id watermark ([Account and telemetry](account-and-telemetry.md)).

## Gotchas

- Construct every model a flow needs **before its first paid call** (the thumbnail flow does), so a missing setting does not waste the calls before it.
- Provider, model and key changes need no restart, but only apply to `LLMService` instances built afterwards.
- `@langchain/*` packages share one `@langchain/core` and pin it tightly. `@langchain/openai` peer-requires `core ^1.2.9`; installing it against an older core builds fine and then dies at Electron startup with `ERR_PACKAGE_PATH_NOT_EXPORTED: './utils/gateway'`, because nextron externalizes every dependency and langchain resolves at runtime. After touching versions, re-check that `structured_output.cjs` still has the `{ parsed: () => null }` fallback that `generateNativeStructured` depends on.
- A `zod validation error` message is load-bearing: `isSchemaIgnored` and `callWithRetry`'s shorter sleep both match on it.
- `getApiKey` is what enforces sign-in; a code path that reads a key any other way bypasses the gate.
