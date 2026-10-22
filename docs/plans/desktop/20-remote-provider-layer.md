# 20 — One layer for online providers (TTS first, then every other online capability)

**Status:** stages 1–3 built 2026-10-16, plus stage 4's adapter and editor UI. Uncommitted. typecheck, lint and `pnpm check` are green (`remoteCall.check`, `voiceProfile.check`); NOT yet run in the app. Stage 4's live OpenRouter call (and the 24 kHz PCM assumption) waits for the user's go. Decisions 1–3 accepted by the user.

## The question

Should online TTS (Sarvam, OpenRouter, more later) get its own layer, a "common factory"? The same layer has to become the base
for other online capabilities. **Yes.** Today every hand-written HTTP integration re-solves the same problems, and solves
them differently.

| Concern | `openrouterImage.ts` (thumbnail) | `sarvamTts.ts` (TTS) | `modelCatalog.ts` |
|---|---|---|---|
| API key | `getApiKey('openrouter')` | `getApiKey('sarvam')` | `getApiKey` |
| Timeout + Stop (abort) | hand-merged AbortController, 180 s | **none** (a hung request blocks the stage forever) | `AbortSignal.timeout` |
| Retry on 408/429/5xx | own loop, 3 tries, exponential | **none** | none |
| 429 cooldown shared by concurrent calls | no | no | n/a |
| Error message from the body | yes | yes | yes, its own way |
| Cost in the Usage ledger | `recordUsage` by hand | **none** (Sarvam bills per character; the Usage page never sees it) | n/a |

Each new capability (OpenRouter speech next, then whatever follows) would copy one of these and drift. That is the cost the
layer removes.

## Options considered

| | Option | Verdict |
|---|---|---|
| A | Keep per-feature integrations, copy the best one each time | Rejected: the table above is what A produces |
| B | A generic "plugin" framework: a `Plugin` base class with every method, dynamic loading, a manifest | Rejected. Nobody installs third-party code into a signed Electron app, and a base class covering speech, images and chat is all stubs. It is complexity with no user. |
| **C** | **Ports and adapters:** one shared *transport* for "call a vendor over HTTP"; each feature owns a small *port* (interface) for its capability; *adapters* implement the port for each provider; a plain registry map picks one | **Chosen.** Each piece has one job, and adding a provider is one adapter file plus one registry line |

"Plugin" in this plan means an adapter compiled into the app, not something loaded at runtime.

## Architecture

```mermaid
graph TD
  subgraph features/tts  [feature owns its capability]
    TTS[ttsSynth.synthesizeWaveform] --> REG[engines/index.ts registry: engineFor(profile)]
    REG --> K[engines/kokoro.ts]
    REG --> S[engines/sarvam.ts]
    REG --> O[engines/openrouter.ts]
    PORT[[engines/types.ts SpeechEngine port]] -.implemented by.- K & S & O
  end
  subgraph features/thumbnail
    IMG[openrouterImage.ts] --> RC
  end
  K --> POOL[ml/workerPool kokoro pool]
  S --> RC[shared/remote/call.ts remoteCall]
  O --> RC
  RC --> PR[shared/remote/providers.ts: base URL, auth header, limits]
  RC --> CD[per-provider Cooldown]
  RC --> LEDGER[shared/llm/usageTracker recordUsage]
  RC --> KEY[shared/settings getApiKey + account gate]
```

### Layer 1 — `shared/remote/`: the transport (knows vendors, knows nothing about speech or images)

It is used by three features (tts, thumbnail, settings' catalog), which meets the repo's "third consumer → `shared/`" rule.

- **`providers.ts`**: the one place an online vendor is described, as data and not code:

  ```ts
  interface RemoteProvider {
    id: Provider                                // the existing settings ids: 'openrouter' | 'sarvam' | 'gemini'
    baseUrl: () => string                       // from core/config, so a dev override still works
    auth: (key: string) => Record<string, string> // Bearer | api-subscription-key | x-goog-api-key
    timeoutMs: number                           // default per vendor (Sarvam hangs; see config.sarvamTimeoutMs)
  }
  ```

- **`call.ts`**, `remoteCall(spec)`: the one function every HTTP integration goes through:

  ```ts
  remoteCall<T>({
    provider: 'openrouter', path: '/audio/speech', body, signal,
    parse: (res: Response) => Promise<T>,       // JSON, bytes, base64 — the adapter decides
    usage: { label: 'tts:speech', model, cost?: (res, value) => number | null }, // books the ledger row
  }): Promise<T>
  ```

  What it handles, in one place:
  - **Key and gate:** `getApiKey(provider)`, which already enforces sign-in for paid calls.
  - **Abort:** timeout plus the caller's Stop signal, merged with `AbortSignal.any`.
  - **Retry:** on 408/425/429/5xx, with backoff and jitter, honouring `Retry-After`.
  - **Shared cooldown:** a 429 trips the provider's `Cooldown` (the existing class), so 8 parallel TTS calls back off together
    instead of spending 8 retries.
  - **Errors:** one `RemoteError { provider, status, kind, message }`. `kind` is one of `auth | quota | rate | bad_request |
    server | network | timeout`, so the UI can say "fix your key" vs "try later" without parsing strings.
  - **Ledger:** every call, success or final failure, books one `llm_calls` row (provider, model, latency, cost when known).
- **What it deliberately does NOT do:**
  - **LangChain chat calls stay on `LLMService`.** They have their own retry ladder: thinking step-down and structured-output
    fallback, which are chat-specific. They share the provider ids, keys and `Cooldown` class, not the loop.
  - **No caching, no queueing.** Concurrency stays where it is today: the stage caps its workers, and GPU work has its own queue.
- Electron-free, with `fetch` injectable, so `tools/checks/remoteCall.check.ts` drives retry, timeout, 429 cooldown and error
  kinds with a stub fetch.

### Layer 2 — the capability port, owned by the feature (`features/tts/engines/types.ts`)

```ts
interface SpeechEngine {
  id: 'kokoro' | 'sarvam' | 'openrouter'
  /** What the voice editor may show for this engine — the UI renders sections from these, never from `id`. */
  capabilities: { blend: boolean; instructions: boolean; speed: [number, number]; maxChars: number; paid: boolean }
  voices(options: EngineOptions): Promise<VoiceInfo[]>
  synthesize(req: SpeechRequest, signal?: AbortSignal): Promise<Waveform>   // always { samples, sampleRate: 24000 }
}
interface SpeechRequest {
  text: string
  speed: number                // pacing x the profile's coefficient (plan 19), clamped to capabilities.speed
  emotion: string; intensity: number
  tension: number              // blend engines only
  instructions?: string        // instruction engines only: the profile's per-emotion sentence
  options: EngineOptions       // the profile's block for this engine: { model, voice } etc.
}
```

- **The port is speech-shaped, not vendor-shaped.** Kokoro (local, no HTTP) implements it too. That is why the port sits
  above the transport and not inside it: "local vs online" is an adapter detail.
- **Output contract:** 24 kHz mono float samples, whatever the vendor sends (WAV, PCM, base64). Adapters resample when a
  vendor can't produce 24 kHz. Nothing downstream changes: WAV encoding, clip timing and the audio mix stay untouched, as with
  today's Sarvam swap.
- **Text splitting** to `maxChars` and concatenation live in one shared helper (moved out of `sarvamTts.ts`), not per
  adapter.

### Layer 3 — adapters and the registry ("the factory")

- **`engines/kokoro.ts`**: today's piscina path, unchanged behaviour.
- **`engines/sarvam.ts`**: today's `sarvamTts.ts` rewritten on `remoteCall`. It gains timeout, retry, cooldown and cost
  booking it never had. Still not in the UI (decision from plan 19) until Sarvam's own gaps are done.
- **`engines/openrouter.ts`**: `POST /audio/speech` with `{ model, input, voice, speed, instructions, response_format: 'pcm' }`.
  The voice list comes from the catalog's `supported_voices`.
- **`engines/index.ts`**: `const ENGINES = { kokoro, sarvam, openrouter } satisfies Record<EngineId, SpeechEngine>` and
  `engineFor(profile)`. A map, not a class hierarchy or a DI container. Adding a provider means one file and one line here;
  `satisfies` makes forgetting either a compile error.
- **`engines/meta.ts`** (import-free): ids, labels, capabilities and option defaults, for the renderer. The editor shows a
  provider's sections from `capabilities` (blend → mix curve and pull; instructions → per-emotion sentence).

### The profile (plan 19) grows by one field per engine

```ts
VoiceProfile {
  engine: 'kokoro' | 'openrouter'   // sarvam joins the UI when its gaps are closed
  ...common (speed, pause, per-emotion speed/pause)
  kokoro:     { baseVoice, emotionVoice, blendPower }  // today's fields, moved
  openrouter: { model, voice }                         // + per-emotion `instructions` in each emotion row
}
```

`normalizeProfile` migrates a stored plan-19 profile (flat `baseVoice`…) into `kokoro: {…}`, so saved profiles keep working.
`profileKey` covers the engine block, so switching engines marks the audio stale like any other voice change.

## How the next online capability uses this

Image generation (thumbnail) moves onto `remoteCall` in the same change: it already has the right behaviour, just hand-written.
A future capability, say an online OCR or a music model, follows the same three steps:

1. Its feature writes a small port.
2. It writes adapters on `remoteCall`.
3. It adds a registry map, and its metadata if the UI needs it.

The transport, keys, Stop, retry, cooldown, errors and ledger come for free and behave the same everywhere.

## Rules this keeps (from CLAUDE.md)

- `shared/remote` imports only `shared/` and `core/`, never a feature. Ports and adapters live in their feature.
- Keys never leave main, and the renderer never sees one (`settingsForUi` is unchanged).
- Every paid call goes through `getApiKey`, so the account gate covers new providers automatically.
- Telemetry stays on the existing allowlist (`toLlmCallEvent`): counts, model, latency, cost; never text.

## Stages

| # | Scope | Check |
|---|---|---|
| 1 | `shared/remote/{providers,call,errors}.ts`; `remoteCall` with injectable fetch | `remoteCall.check.ts`: retry on 503 then success, no retry on 400, `Retry-After` honoured, 429 trips the shared cooldown, timeout → `kind: 'timeout'`, Stop → AbortError not retried, a ledger row per call |
| 2 | Move `openrouterImage.ts` and `sarvamTts.ts` onto `remoteCall`, with no behaviour change except Sarvam gaining timeout, retry and booking | existing checks; one free dry-run with a bad key → `kind: 'auth'` message |
| 3 | `engines/` port + registry + meta; Kokoro and Sarvam as adapters; `synthesizeWaveform` dispatches via `engineFor(profile)`; the profile gains `engine` + per-engine blocks with migration | `voiceProfile.check` still proves the default sounds identical; a stub engine test for the contract (24 kHz, splitting) |
| 4 | OpenRouter speech adapter + `supported_voices` catalog + editor sections driven by `capabilities` | **paid: one live call only with the user's go**; ledger row with cost |

## Decisions needed

1. **Option C** (ports and adapters + shared transport) over a generic plugin framework. Recommended.
2. **Move thumbnail image generation onto the transport in stage 2**, not later, so the layer has two real users from day one.
   Recommended.
3. **Whether the provider list in Settings → Providers stays the single list of vendors.** Recommended yes: `shared/remote`
   reuses `Provider` from `slots.ts`, so a new vendor is added there once and is both a key row and a transport entry.
