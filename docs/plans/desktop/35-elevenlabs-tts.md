# Plan 35 — ElevenLabs voice, and engines that own their settings

Status: BUILT 2026-11-20, uncommitted. Stages 1–5 done; not yet tried against the live ElevenLabs API (no key on
the dev machine). Changes from the plan below while building:
- Sarvam got an engine and no spec (it's no profile choice), so `EngineId = ProfileEngine | 'sarvam'`.
- No ▶ on ElevenLabs' own `preview_url`: the editor's Listen already voices the draft.
- Cap is 2, not 3 (the free plan's limit).
- A catalog failure shows the server's own words ("No ElevenLabs API key — add it in Settings → Providers.").
- **Continuity, added after (2026-11-20):** request stitching with text fallback per side, the stage voicing ElevenLabs one
  panel at a time in reading order (cap 1, not 2), ids in `audio_results.speech_request_ids`, and billed engines' panel
  wavs kept in `storage/voice/`. `eleven_v3` gets text context only (no stitching there). See docs/desktop/stages/tts.md "Continuity across panels". Open: whether context text
  is billed (main.log logs `character-cost` on the first such line), and whether `eleven_v4` takes stitching (assumed yes).

## What exists (plan 20)

The factory the user asked for is already there:

- `features/tts/engines/types.ts`: the port, `SpeechEngine { id, synthesize(SpeechRequest, signal) → Waveform }`.
  Every engine returns mono 24 kHz, so nothing after `ttsSynth` knows who spoke.
- `engines/index.ts`: the registry, `ENGINES = { kokoro, openrouter, sarvam } satisfies Record<EngineId, SpeechEngine>`, plus `engineFor(profile)`.
- `engines/meta.ts`: engine facts with no imports (name, note, `blend`, languages). The editor renders from these.
- Shared helpers: `speakInChunks` (per-request text limit), `decodeSpeech` (any mp3 → Waveform, speed applied with ffmpeg `atempo`).
- `shared/remote`: the transport. It handles the key, timeout, retries, one 429 cooldown per vendor, `RemoteError`, and the ledger row.

So **synthesis** is already one file per vendor. The weak part is **settings**. An engine's settings block is still
hard-coded outside its own file, in eight places:

| Place | Engine-specific code |
|---|---|
| `voiceProfile.ts` | `VoiceProfile.kokoro/openrouter` types, defaults, `normalizeProfile` per block, `profileProblem` `if engine === 'openrouter'`, `PROFILE_ENGINES` |
| `ttsSynth.ts voiceLabel` | `engine === 'sarvam' ? … : engine === 'kokoro' ? … : openrouter.model` |
| `ttsSynth.ts isCurrentVoice` | Kokoro legacy label (keep, it's history) |
| `router.ts speechModels` | OpenRouter-only catalog |
| `VoiceProfileEditor.tsx` | `ENGINE_ICON` map, the OpenRouter picker section |
| `VoiceCard.tsx` | `p.openrouter.voice` summary |
| `shared/remote/providers.ts` | vendor URL/auth (correct place, stays) |
| `shared/settings/slots.ts PROVIDERS` | where a key lives. **Trap:** `general`/`narrate` slots use `providers: PROVIDERS`, so adding `elevenlabs` there would offer it as an LLM |

Adding ElevenLabs the current way means touching all eight. Done the way below, it's two files plus one line in each registry.

## Design: an engine = spec (no imports) + adapter (runtime)

The two halves exist because the renderer and `tools/checks` value-import the settings side, and that side must stay
free of imports. The adapter side calls `remoteCall` and the worker pools.

```
engines/
  types.ts             SpeechEngine port (unchanged) + EngineSpec<S> below
  specs.ts             SPECS = { kokoro, openrouter, sarvam, elevenlabs } satisfies Record<EngineId, EngineSpec>  (import-free)
  index.ts             ENGINES registry + engineFor (unchanged shape)
  kokoro/   spec.ts  engine.ts
  openrouter/ spec.ts engine.ts catalog.ts
  sarvam/   spec.ts  engine.ts
  elevenlabs/ spec.ts engine.ts catalog.ts
  audio.ts chunked.ts  shared helpers (unchanged)
```

```ts
/** Everything about an engine's settings block, import-free. meta.ts's fields fold in here. */
export interface EngineSpec<S> {
  name: string; note: string; blend: boolean; languages: readonly string[]
  offered: boolean                         // shown in the editor (sarvam: false, still env-only)
  defaults: S
  normalize(raw: unknown): S               // clamp/trim; the one gate for this block
  problem(s: S): string | null             // "Choose a voice…"; null = can speak
  label(s: S): string                      // what audio_results.voice records beyond profileKey (voice id, model)
  summary(s: S): { name: string; detail: string }  // VoiceCard
}
```

Then `voiceProfile.ts` loops over `SPECS` and has no `if engine === …` left:

- `VoiceProfile` = shared fields (`engine, speed, pause, emotions`) plus one block per engine, keyed by id. **The stored JSON
  shape is unchanged** (`{ kokoro: {...}, openrouter: {...} }` already is "a block per id"), so saved profiles need no migration.
  A new `elevenlabs` block fills from `defaults` through `normalize`.
- `normalizeProfile`: `for (id of ENGINE_IDS) out[id] = SPECS[id].normalize(p[id])`.
- `profileProblem`: the language check, then `SPECS[engine].problem(profile[engine])`.
- `profileKey`: already hashes `voices[engine]`. Keep Kokoro's `mix` carve-out as it is; it exists for audio made before `mix`.
- `voiceLabel` in ttsSynth: `${engine}:${SPECS[engine].label(block)}:${profileKey}`. Sarvam's label reads its env config,
  so its spec gets `label` from a value the adapter passes in. Or simpler: Sarvam keeps its one special case in ttsSynth
  (it's dev-only).

Renderer: `components/voice/engines/<id>.tsx`, one settings section per engine, in a map
`satisfies Record<OfferedEngineId, Component>`. `ENGINE_ICON` moves into that map. The editor renders
`SECTIONS[value.engine]`. Kokoro's blend section stays capability-driven (`blend`), as now.

Catalogs (model/voice pickers): each online engine has its own `catalog.ts` and its own tRPC query
(`tts.speechModels` stays, `tts.elevenlabsCatalog` is added). The two shapes differ: OpenRouter's voices hang off a model, ElevenLabs'
are a separate list. One generic `catalog(engine)` would need a union type that the renderer narrows by id anyway,
so it buys nothing. **ponytail:** add it if a third catalog engine shows up.

What this deliberately does NOT add: a class hierarchy, a factory function, DI. A plain object per engine plus a
`satisfies Record<EngineId, …>` table is the factory: a missing piece is a compile error.

## ElevenLabs adapter

Confirmed against current docs (context7, 2026-11-20). Recheck model ids at build time: there is a v4 now, and the list
should come from `GET /v1/models`, not a constant.

- **Transport:** `REMOTE_PROVIDERS.elevenlabs = { baseUrl: 'https://api.elevenlabs.io', auth: k => ({ 'xi-api-key': k }), timeoutMs: 120_000 }`.
- **Key:** add `elevenlabs` to Settings' key providers **without** making it an LLM provider. Split `slots.ts` into
  `PROVIDERS` (holds a key: gemini, openrouter, sarvam, elevenlabs) and `LLM_PROVIDERS` (gemini, openrouter, sarvam), and point
  `general`/`narrate` at `LLM_PROVIDERS`. Then check the Settings keys screen and `getApiKey` read `PROVIDERS`.
- **Call:** `POST /v1/text-to-speech/{voice_id}?output_format=mp3_44100_128`, body
  `{ text, model_id, voice_settings: { stability, similarity_boost, style, speed: 1 }, previous_text?, next_text? }`.
  - **Speed is ours, not theirs.** The API speed range is 0.7–1.2, and the app's `SPEED_RANGE` is 0.5–2. Send `speed: 1` and let
    `decodeSpeech(bytes, 'mp3', speed)` apply `atempo`, the same as OpenRouter. Then the profile's speed and per-emotion pacing work the same
    on every engine.
  - mp3, not `pcm_24000`, so `decodeSpeech` is reused as it is (the file states its own rate). pcm would only save one ffmpeg pass,
    and speed needs ffmpeg anyway.
  - **Chunks:** `speakInChunks(text, lang, 2500, …)`. Panels are far below that; the Shorts whole-script call can go over. Pass the
    neighbouring chunk as `previous_text`/`next_text` so the joins don't reset the intonation (needs a small `speakInChunks`
    change: hand the piece's index or neighbours to `speak`).
- **Emotion, and ElevenLabs' advantage:** OpenRouter only hears emotion as pace and pauses. Here `tension` (0–1, already in
  `SpeechRequest`) can drive `stability` (lower = more expressive):
  `stability = clamp(base − tension × range, 0, 1)`, with `base`/`range` in the block. That's a real voice change per line, like Kokoro's blend.
  Expose it as a capability `expressive: true` in the spec, so the editor shows the emotion "pull" slider by capability and not by id.
- **Settings block:** `{ model: string, voiceId: string, voiceName: string, stability: number, expressiveness: number, similarity: number, style: number }`.
  `problem`: no model / no voice → "Choose an ElevenLabs model and voice." `label`: `${model}/${voiceId}`.
- **Catalog:** `GET /v1/models` filtered on `can_do_text_to_speech` (plus each model's languages), and `GET /v2/voices`
  (the user's library: name, `preview_url` for ▶ without a billed call). Cached per session like `listSpeechModels`.
- **Languages:** spec `languages: ['en']` for now (other languages are PAUSED, plan 25). Multilingual models make this a one-line change later.
- **Cost/ledger:** remoteCall writes the row (`label: 'tts:speech', model`). ElevenLabs bills credits per character and returns
  no cost. Record the character count in the row if the ledger has a field for it; otherwise leave cost empty, as with Sarvam.
- **Concurrency:** the stage runs `ttsParallelWorkers` (up to 8) at once, and ElevenLabs' concurrency limit by plan is lower
  (free tier is a few requests). The 429 cooldown would absorb it, but each 429 costs a wait. Add optional
  `maxConcurrent` to the spec; `tts.ts` uses `min(config.ttsParallelWorkers, spec.maxConcurrent ?? ∞)`. ElevenLabs: 3,
  which is safe on every plan. OpenRouter could take one too.
- **Errors:** auth/quota (`RemoteError` `auth`|`quota`, ElevenLabs answers 401 / 402-ish `quota_exceeded`) already stop the
  stage once (`ttsSynth.ts` stopsStage). Check how the quota error comes back and that `remoteCall` classifies it as `quota`,
  not `bad_request`.

Not in this plan (later, each its own decision):
- **`/with-timestamps`**: ElevenLabs returns character timings, which could replace the parakeet aligner for this engine.
  Alignment lives in `synthesizePanelAudio` and handles every engine the same; leave it until the aligner is shown to be wrong on ElevenLabs audio.
- **v3/v4 audio tags** (`[whispers]`, `[excited]`) per emotion. They'd go in inside the adapter, after `spokenText`, so the aligner still
  gets clean text. Needs listening tests first; tags on a model that doesn't know them get spoken aloud.
- Voice cloning, pronunciation dictionaries.

## Stages

1. **Refactor, no behaviour change.** Add `EngineSpec`, move each engine's settings code into `engines/<id>/spec.ts`, fold
   `meta.ts` into `specs.ts`, turn the `voiceProfile.ts` / `voiceLabel` / VoiceCard / editor branches into spec lookups.
   Gate: `tools/checks/voiceProfile.check.ts` stays green **unchanged**, especially the "defaults = old hardcoded values" and
   `profileKey` stability checks, so no existing audio turns stale. Add one assertion: `profileKey` of a stored
   pre-refactor profile is byte-identical.
2. **Provider split.** `LLM_PROVIDERS` vs `PROVIDERS`, the ElevenLabs key row in Settings, `REMOTE_PROVIDERS.elevenlabs`.
   Gate: typecheck; the narrate/general pickers don't list ElevenLabs; the keys screen does.
3. **Adapter + catalog.** `engines/elevenlabs/{spec,engine,catalog}.ts`, registry lines, `tts.elevenlabsCatalog`.
   Check script: `normalize`/`problem`/stability mapping (pure). One live ▶ preview, which bills **one line**: ask the user first.
4. **Editor section.** `components/voice/engines/elevenlabs.tsx`: model select, voice select with preview ▶ (their `preview_url`,
   free), stability/expressiveness/similarity/style sliders. Dark + light screenshots.
5. **Concurrency cap** (`maxConcurrent`) and the quota-error check. Then voice one chapter, only on the user's go:
   it's billed per character, roughly the chapter's narration length.

Stages 1–2 can ship without ElevenLabs. Stage 1 is the "better design" on its own.
