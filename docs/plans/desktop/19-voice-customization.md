# 19 — Voice customization (TTS settings the user controls)

**Status:** stages 1–4 built 2026-10-16, uncommitted (typecheck, lint, `pnpm check` green; API verified live; UI not yet seen in the app). Stage 5 (OpenRouter) not started. Decisions: series-scoped, Sarvam set aside, pacing at voicing time + overall speed coefficient, two-voice mixer only (no 1–3 mix).

## What the user asked for

- TTS settings the user controls instead of hardcoded ones:
  - voice selection;
  - the mixer;
  - a speed coefficient;
  - per-emotion values.
- One editor shown in two places: **Settings** (the app-wide default) and the **chapter pipeline**, as a TTS stage pane beside the others (chunk, Cast ID, narration and video have one; TTS does not).
- Shaped so an **OpenRouter voice model** can be added later.

## How it works today (what is hardcoded, and where)

| Knob | Lives in | Used by |
|---|---|---|
| Provider (`kokoro` or `sarvam`) | env `TTS_PROVIDER`, `core/config.ts` | `ttsSynth.synthesizeWaveform` |
| Kokoro base voice `am_adam` | env `TTS_VOICE_BASE` | `kokoro.worker.ts` |
| Kokoro "tension" voice `am_michael` | env `TTS_VOICE_TENSION` | same |
| Blend curve: `w = tension ** power` | env `TTS_VOICE_BLEND_POWER` (1.0) | `blendedStyleSlice` |
| Default tension 0.5 | env `TTS_VOICE_DEFAULT_TENSION` | fallback when a row has none |
| Per-emotion speed, tension delta and pre-roll pause; short/long-line rules; pause cap | `features/narration/pacing.config.ts` (`PACING`) | `applyChunkPacing` |
| Sarvam speaker `varun`, model `bulbul:v3` | env | `sarvamTts.ts` |
| Phonemizer language `en-us` | hardcoded in `kokoro.worker.ts` | every Kokoro voice, including British ones (wrong for `bf_`/`bm_`) |

**The catch that shapes the plan:** pacing is computed in the **narration** stage. `graph.ts` calls `applyChunkPacing` and stores
`voice_speed` / `voice_tension` / `voice_pause` on `narration_results`. TTS only reads those stored numbers. So if a user edited
"sadness = slower" today, nothing would change until narration ran again, which is a paid LLM call.

Nothing in the renderer edits those per-panel numbers. A grep of `renderer/` finds no `voiceSpeed`, `voicePause` or
`voiceTension`. So moving the computation is safe.

## Kokoro vs online voices: what is common, what is not

| Concept | Kokoro (local) | Sarvam Bulbul | OpenRouter `/api/v1/audio/speech` |
|---|---|---|---|
| Pick a voice | 54 style vectors (28 English: `af_ am_ bf_ bm_`) | `speaker` name | `voice`, per model (`supported_voices` in `GET /models?output_modalities=speech`) |
| Speed | `speed` input | `pace` 0.5–2 | `speed` multiplier |
| Pause between panels | ours: silence the app inserts | ours | ours |
| **Mixer** (blend voices) | yes: style vectors are averaged, so any weighted mix works | no | no |
| **Emotion** | indirect: emotion moves the blend toward the "tension" voice | none | `instructions` text ("speak with quiet grief"), honoured by gpt-4o-mini-tts, Gemini TTS and Fish; ignored by others |
| Cost | free, CPU | per character | per character or per second, per model |

So the profile has a **common part** that every provider honours: speed coefficient, pause coefficient, and per-emotion
speed/pause. It also has a **provider part** that only that provider reads:

- Kokoro: the voice mix, and per-emotion tension (how far the emotion pulls toward the second voice).
- OpenRouter: model, voice, and a per-emotion `instructions` sentence. That sentence is the online counterpart of Kokoro's
  per-emotion tension.
- Sarvam: speaker.

The UI shows only the active provider's part.

## Design

### 1. One `VoiceProfile` type

It lives in `features/tts/voiceProfile.ts`. The file is import-free, so the renderer can value-import it, like `slots.ts`, and
`tools/checks/` can run it under plain node.

```ts
interface VoiceProfile {
  provider: 'kokoro' | 'openrouter'   // Sarvam stays env-only (decision 4)
  speed: number                 // global coefficient, multiplies every computed speed (default 1)
  pause: number                 // global coefficient on pre-roll pauses (default 1)
  emotions: Record<Emotion, {   // overrides of PACING.emotion; absent = the reviewed default
    speed?: { base: number; slope: number; limit: number }
    pause?: { from: number; base: number; slope: number } | null
    tension?: number            // Kokoro: blend delta
    instructions?: string       // OpenRouter: delivery direction
  }>
  kokoro: { mix: { voice: string; weight: number }[]; tensionVoice: string; blendPower: number }
  openrouter?: { model: string; voice: string }
}
```

- **Defaults:**
  - `DEFAULT_VOICE_PROFILE` holds today's exact values (`am_adam`→`am_michael`, power 1, every `PACING` number).
  - An untouched install sounds identical.
  - `pacing.config.ts` stays the reviewed baseline: user edits are overrides with "reset to default", not a fork of the
    numbers.
- **Mixer:** `mix` is the base voice as a weighted blend of 1–3 voices; one entry reproduces today. The emotion pull still goes
  toward `tensionVoice`, by the existing curve.
- **Validation:** a zod schema for the tRPC boundary, plus a `clampProfile()` that keeps every value in a safe range (speed
  0.5–2, pause 0–1.5 s, weights normalised).

### 2. Where it is stored, and which one wins

- **App default:** `app_settings` key `tts.profile`, as JSON. This is the Settings page.
- **Series override:** a new nullable `series.voice_profile` JSON column (`pnpm db:generate`). Null means the series follows the
  app default. A series is one narrator, so this is where "this series uses a female British voice" belongs.
- **Effective profile:** `resolveVoiceProfile(seriesSlug)` = series ?? app default ?? `DEFAULT_VOICE_PROFILE`, then
  `clampProfile`.
- **No per-chapter level.** One narrator per series; add a chapter level when someone asks for it.
- **Existing columns:**
  - `series.narrator_voice_path` (unused: only accepted by `series.update`) is removed in the same migration.
  - The Kokoro env knobs (`TTS_VOICE_*`) are removed: the profile's defaults replace them, matching the "provider and model
    live in Settings, not `.env`" rule.
  - `TTS_PROVIDER` and the `SARVAM_*` knobs stay (decision 4). With `TTS_PROVIDER=sarvam`, the profile's common part (speed,
    pause, emotions) still applies and its Kokoro part is ignored.

### 3. Pacing moves to TTS time

- `applyChunkPacing(emotion, intensity, text, profile)` takes the profile and applies overrides and coefficients.
- The TTS stage, `ensurePanelAudio` and the outro all call it at synthesis time with the series' effective profile.
- The `voice_*` columns on `narration_results` are no longer read. They stop being written in the same change and are dropped
  in a later migration (two steps, so a rollback still has data).
- `narrationRefresh.ts` and `graph.ts` stop calling pacing. Narration produces text plus emotion and intensity; that is all TTS
  needs.

### 4. Knowing when audio is out of date

- `audio_results.voice` records `profileKey(profile)` (a short hash of the effective profile) instead of `"am_adam+am_michael"`.
- A chapter is **stale** when any panel's audio key differs from the current one. The TTS pane shows "Voice settings changed —
  re-voice this chapter (~N panels)", and running it chains to clean (cache hit) and video, as a normal run from `tts` does.
- `ensurePanelAudio` already re-synthesizes missing scratch WAVs. It now re-synthesizes when the key differs, so a restored WAV
  always matches the current settings.

### 5. Preview (you can't tune a voice you can't hear)

- `tts.preview` mutation, input `{ profile, emotion, intensity, text? }`. It synthesizes with the *unsaved* profile and writes a
  scratch WAV to `storage/tmp`.
- It returns a media-server URL `/tts-preview/<id>`, a new route next to `/audio/<panelId>`. Bytes never go over tRPC (house
  rule).
- In the editor, each emotion row gets a play button, using a fixed sample line per emotion unless the user types their own.
- The chapter pane plays the chapter's *real* panel lines.

### 6. Voice list

- `tts.voices` returns the Kokoro voices read from the `voices-v1.0.bin` npz (54 names), labelled by prefix (`a`/`b` =
  American/British, `f`/`m` = female/male).
- **Only the 28 English voices are offered.** The others need other phonemizers, and the narration is English
  (`NARRATION_LANGUAGE=en`); Hindi already goes through Sarvam.
- Fixes the phonemizer: `bf_`/`bm_` voices get `en-gb`.
  - Not the mix as a whole: if the mix combines American and British voices, the first voice decides.
- OpenRouter voices come from the model catalog (stage 5).

### 7. UI

- **`VoiceProfileEditor`** (`renderer/components/voice/`): one component, used in both places. Sections, top to bottom:
  1. **Provider** (Kokoro / OpenRouter, the latter disabled until stage 5).
  2. **Voice**: Kokoro mix rows (voice select + weight slider, up to 3) plus "emotion voice" select and pull curve; or
     OpenRouter model + voice.
  3. **Overall**: speed coefficient and pause coefficient sliders.
  4. **Emotions**: one row per emotion (tension, sadness, hype, humor, warmth, neutral):
     - speed at low and high intensity, shown as two sliders and stored as base/slope;
     - pause;
     - Kokoro "pull";
     - or the OpenRouter instruction;
     - each row has ▶ preview and ↺ reset.
  - shadcn `Slider`/`Select`/`Collapsible`, added with the CLI, never hand-written.
- **Settings page:** a "Narrator voice" card, editing the app default.
- **Chapter page:** `'tts'` joins `VIEWS` in `pages/library/chapter.tsx`, with a `TtsView` inside `StagePane`. It shows:
  - the **series'** profile in the editor, with a "Use app default / Custom for this series" switch;
  - the stale banner with the re-voice button;
  - the chapter's panel lines with emotion, intensity and duration, each playable.
- Editing in the chapter pane edits the series, and the pane says so in one line. There is no chapter-level override (§2).

### 8. OpenRouter provider (later, but the shape is fixed now)

- `features/tts/openrouterTts.ts`: `POST /api/v1/audio/speech` with
  `{ model, input, voice, speed, instructions, response_format: 'pcm' }`.
  - PCM is decoded to the same `{ samples, sampleRate }` the other two return.
  - Nothing downstream of `synthesizeWaveform` changes; the swap already works this way for Sarvam.
- Catalog: `GET /models?output_modalities=speech` gives `supported_voices` and pricing. It follows the existing
  `modelCatalog.ts` pattern (one cached fetch per session).
- Key: the existing OpenRouter key (Settings → Providers). The `requireAccountForPaidCall` gate already covers `getApiKey`.
- Cost: `recordUsage()` into the `llm_calls` ledger, as `openrouterImage.ts` does, so the Usage page shows voice spend.
- Concurrency: `ttsStage` already caps workers and backs off for a metered provider.

## Stages (for delegate-stage)

| # | Scope | Check |
|---|---|---|
| 1 | `voiceProfile.ts` (type, defaults = today, zod, `clampProfile`, `profileKey`); `applyChunkPacing` takes a profile; tools/checks/voiceProfile.check.ts proving **the default profile reproduces today's pacing numbers exactly** for every emotion × intensity × line length | `pnpm check`, `pnpm typecheck` |
| 2 | Storage: `app_settings` key, `series.voice_profile` column, drop `narrator_voice_path`; `resolveVoiceProfile`; TTS stage, `ensurePanelAudio`, outro and refresh read it; pacing moves out of narration; `audio_results.voice` = profile key; Kokoro worker takes `mix` + per-voice phonemizer language; env knobs removed | db.check for resolve order; boot dev, voice one chapter with the default profile, **durations equal to before** (same text + numbers = same audio) |
| 3 | tRPC `tts.*`: `voices`, `profile.get/set` (app, series), `preview`, `staleness(chapterId)`; `/tts-preview/<id>` route | check script for the router's zod; curl the preview URL |
| 4 | UI: `VoiceProfileEditor`, Settings card, chapter `TtsView` + stale banner + panel line list | in-app: change a voice, preview, re-voice a chapter, hear it in the video |
| 5 | OpenRouter TTS provider + catalog + usage ledger (**paid: needs the user's go before any live call**) | one call with the user's go; ledger row appears |

## Decisions

| # | Question | Answer |
|---|---|---|
| 1 | Scope of a saved profile | **User (2026-10-16): the whole series, not chapter-scoped.** App default + per-series override, as in §2. |
| 2 | Pacing at voicing time | **User: yes**, plus an overall speed coefficient (e.g. 1.5×) — built as `VoiceProfile.speed`; clip length follows the audio, so the video shortens with it |
| 3 | What "mixer" means | **User: the two-voice blend is enough.** Built as base voice + emotion voice + mix curve; the 1–3 voice `mix` in §1 was NOT built |
| 4 | Sarvam in the UI | **User (2026-10-16): set aside, "needs a lot done".** Not in the editor; `TTS_PROVIDER=sarvam` and its env knobs stay as they are for developers. The Provider select offers Kokoro (and OpenRouter after stage 5). The `sarvam` part of `VoiceProfile` and the Sarvam row of §6 are dropped; its env knobs are NOT removed in stage 2. |
