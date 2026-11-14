# TTS (text-to-speech)

Voices each narrated panel to a WAV with the series' **voice profile**, records its duration and pause (which set clip timing in the video), and re-synthesizes on demand when the scratch WAV is missing or was voiced with other settings. A [pipeline](../pipeline.md) stage after `narration`.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/tts/tts.ts` | `ttsStage`: bounded worker loop over the chapter's narration rows. |
| `apps/desktop/main/features/tts/ttsSynth.ts` | `synthesizeWaveform` (the one gate every voicing passes), `synthesizePanelAudio`, `ensurePanelAudio(WithStatus)`, `synthesizePanelAudioWithRetry`, `synthesizeAdHocAudio`, `voiceLabel`, `isCurrentVoice`, `panelAudioPath`. |
| `apps/desktop/main/features/tts/voiceProfile.ts` | Import-free. `VoiceProfile`, `DEFAULT_VOICE_PROFILE` (the old hardcoded values), `KOKORO_VOICES`, `VOICE_LIMITS`, `normalizeProfile`, `profileKey`, `profileProblem`. The renderer value-imports it. |
| `apps/desktop/main/features/tts/voiceSettings.ts` | Where profiles live: the app default in `app_settings` (`tts.voiceProfile`), a series' own in `series.voice_profile` (null = follow the default). `voiceProfileFor(slug)`, `voiceProfileForPanel(id)`. |
| `apps/desktop/main/features/tts/router.ts` | tRPC `tts.*`: `speechModels`, `profile`, `setAppProfile`, `setSeriesProfile`, `preview`, `chapterLines`. |
| `apps/desktop/main/features/tts/engines/` | The `SpeechEngine` port (`types.ts`: `SAMPLE_RATE` 24 kHz, `SPEED_RANGE` 0.5–2, `VoiceSetupError`), `meta.ts` (import-free name/note/`blend` per engine), adapters `kokoro.ts`, `openrouter.ts`, `sarvam.ts`, `chunked.ts` (`speakInChunks`), `audio.ts` (`decodeSpeech`), and the registry `index.ts` (`engineFor`). |
| `apps/desktop/main/features/tts/ttsText.ts` | TTS-only text transforms: `expandTitlesForSpeech`, `splitForTts`, `transformProsody`. |
| `apps/desktop/main/ml/workers/kokoro.worker.ts` | Piscina worker: phonemize (British voices with `en`, American with `en-us`), tokenize, blend voices, ONNX inference, trim silence. |
| `apps/desktop/main/shared/remote/` | The transport the online engines use (see [llm-and-settings](../llm-and-settings.md#online-vendors-over-http-sharedremote)). |
| `apps/desktop/main/shared/db/repository/audioResults.ts` | `audio_results`. |
| `apps/desktop/renderer/components/voice/` | `VoiceCard` (Settings → Narrator voice) and `VoiceProfileEditor`. |
| `apps/desktop/renderer/components/chapter/views/TtsView.tsx` | The chapter page's TTS view: every line with its audio, stale lines flagged, the series' voice editor. |

## What it does

For each latest `narration_results` row of the chapter it produces a 24 kHz mono WAV and one `audio_results` row: `voice` (`voiceLabel`: engine, voices or model, and the profile key), `speed`, `appliedPause`, `durationSeconds`. The video stage times every clip as `pause + audio duration` from that row, so **the duration in the row, not the narration text, drives video length**.

## Voice profiles (plan 19)

A profile is: `engine` (`kokoro` | `openrouter`), an overall `speed` and `pause` coefficient, a per-emotion pacing table (speed curve, `tension` = pull toward the emotion voice, pre-roll pause; the `pacing.config.ts` shape), and each engine's own block (`kokoro: {baseVoice, emotionVoice, blendPower}`, `openrouter: {model, voice}`). The defaults are exactly the values that used to be hardcoded (am_adam / am_michael, blend power 1), so an untouched install sounds as it did (`tools/checks/voiceProfile.check.ts`).

- **Pacing is applied at voicing time**, not stored by narration: `applyChunkPacing(emotion, intensity, text, profile)` runs inside `synthesizePanelAudio`. Narration writes `voiceSpeed/voiceTension/voicePause` as null. A profile edit is heard on the next voicing without re-narrating.
- **Stale audio is re-voiced.** `audio_results.voice` carries `profileKey(profile)`. `ensurePanelAudio` treats a WAV voiced with other settings as missing, so a video re-render brings it up to date. Audio from before profiles (label `am_adam+am_michael`) counts as current while the profile is still the default.
- **One gate.** Every profile read or sent passes `normalizeProfile` (missing fields filled, numbers clamped to `VOICE_LIMITS`, unknown voices replaced). `profileProblem` (an OpenRouter engine with no model or no voice) is checked by the editor (Save stays off), the router (refuses to store it) and `synthesizeWaveform` (throws `VoiceSetupError` before panel 1).
- **Levels:** app default and per series. A series is one narrator, so there is no per-chapter level.

## Word timing (plan 25)

`synthesizePanelAudio` times the words it just voiced: `spokenText(text, language)` is the one function for what the voice says (the engine and the aligner both use it), and `alignSpoken` hands those samples to the `SpeechAligner` (`features/subtitles/align`, model `aligner-en`) while they are still in memory. The result goes to `audio_results.word_timings` with the model tag in `aligner`; null = not aligned. It **never fails voicing**: no aligner, no model, or a failed run stores nulls ("unavailable" is logged once per session). There is no align stage, so every engine, re-voice and refresh gets timings. Subtitle cues read them (see [Video](video.md#subtitles)).

## Panel audio is scratch, not an asset

WAVs land in `storage/tmp/panel-<id>.wav` (`panelAudioPath`, derived from the id; no column stores it), wiped at startup. Only metadata is durable. `ensurePanelAudio(panelId)` returns the path, **re-synthesizing from `narration_results`** if the file is gone or stale, so the video stage and the localhost `/audio/<panelId>` route both work after a restart. `ensurePanelAudioWithStatus` also says whether it had to (`restored`), which the video stage counts. Concurrent callers for one panel share a single in-flight synthesis. The media server receives this function by injection (`startMediaServer({panelAudio})`), never by import (`shared/` cannot import `features/`).

Files are written to a temp path and renamed, so ffmpeg or the server never opens a half-written WAV.

## Engines

`engineFor(profile)` picks the adapter: the profile's `engine`, except that `TTS_PROVIDER=sarvam` (a developer setting) forces Sarvam. Every adapter returns a `Waveform` at 24 kHz, so nothing downstream knows which one spoke. `synthesizeWaveform` cleans the text (`cleanNarrationText` → `expandTitlesForSpeech` → `transformProsody`), returns a one-sample near-silent clip for empty text, and clamps speed to `SPEED_RANGE`.

| | Kokoro | OpenRouter speech | Sarvam Bulbul v3 |
|---|---|---|---|
| Chosen by | profile (default) | profile | `TTS_PROVIDER=sarvam` only |
| Where | local ONNX in a piscina pool | `POST /audio/speech` via `remoteCall` | `POST https://api.sarvam.ai/text-to-speech` via `remoteCall` |
| Cost | free | billed per line | billed per character |
| Voice | blends `baseVoice` and `emotionVoice` by `tension ** blendPower` | one named voice (required: some models pick a new speaker per request without one) | `SARVAM_TTS_SPEAKER` (default `varun`); no blending |
| Speed | passed to the model | applied locally by ffmpeg `atempo` (`decodeSpeech`: MP3 → 24 kHz mono), since models ignore `speed` and raw PCM carries no rate | Bulbul's `pace` |
| Limit | phoneme length 510; long text split at sentences in the worker | 4000 chars, split by `speakInChunks` | 2500 chars, split by `speakInChunks` |

`tts.speechModels` lists OpenRouter's speech models (`/models?output_modalities=speech`), keeping only those with named voices; one fetch per session, a failure is not cached.

## Stage flow (`ttsStage`)

1. Load the chapter's latest narration rows; return if none.
2. Run with `min(ttsParallelWorkers, rows)` workers pulling from a shared queue. **The cap is enforced here**, not by piscina's `maxThreads`: online engines have no pool, so a `Promise.all` would open 60+ concurrent metered requests.
3. Per row `synthesizePanelAudioWithRetry`: up to `pipelineMaxRetries` (3) attempts with `attempt * 1000` ms backoff. A `bad_request` from a vendor is not retried. After the last attempt it **logs and returns false** so one bad panel does not abort the stage. Cancellation rethrows.
4. **Fatal for the stage:** a `VoiceSetupError`, or a `RemoteError` of kind `auth` or `quota`. Every panel would fail the same way, so the queue is emptied and the stage fails once with that message.
5. If **every** panel failed, the stage throws ("Voicing failed for all N panels") instead of finishing green with no audio.
6. Progress `n/total panels`.

No "already synthesized" check: every stage reprocesses its input set; resume is at stage level via `jobs`.

## Kokoro pool sizing

`ttsParallelWorkers` = `TTS_PARALLEL_WORKERS` or `min(8, cpus-1)`. Local admission is further capped by Performance mode (Quiet/Balanced/Fast ceilings 2/4/8), available CPU parallelism, and a conservative RAM allowance; the configured pool ceiling still applies. Changes affect newly admitted tasks. One session per worker, each pinned to one ONNX thread (`intraOpNumThreads: 1`); default-thread sessions each size their pool to the machine and fight. Measured over 24 synths: 4 sessions at default threads 17.2 s, 8 at one thread 10.4 s, 16 at one thread 11.0 s. Weights are **not** shared between sessions (~670 MB each, measured 2026-10-15), so the pool releases idle workers after 60 s (`IDLE_RELEASE` in `ml/workerPool.ts`, see [ml-and-models](../ml-and-models.md)). Kokoro is deliberately not on the GPU cascade (24–40% slower on WebGPU); `TTS_EXECUTION_PROVIDERS=cuda,cpu` to re-measure on real CUDA.

## tRPC (`tts.*`)

| Procedure | Behavior |
|---|---|
| `speechModels({refresh?})` | OpenRouter speech models and their voices. Not billed. |
| `profile({seriesSlug?})` | `{app, series}`; `series` null = follows the app default. |
| `setAppProfile(profile)` / `setSeriesProfile({seriesSlug, profile \| null})` | Normalized and refused if `profileProblem`; null puts a series back on the default. |
| `preview({profile, emotion})` | Speaks a fixed sample line for that emotion with an **unsaved** profile; served from `storage/tmp/tts-preview-*.wav` via the media server's `/tmpaudio/` route. Only the latest preview file is kept. |
| `chapterLines({chapterId})` | Every narrated line with its audio URL, duration, and whether it is stale under the series' current profile. |

## UI

Settings → **Narrator voice** edits the app default. The chapter page's **TTS** view lists the lines, plays them, flags stale ones, and edits the series' own profile. Audio also plays in `NarrationView` and the editor via `panelAudioUrl`.

## Config

`TTS_PROVIDER` (only `sarvam` changes anything), `TTS_PARALLEL_WORKERS`, `TTS_EXECUTION_PROVIDERS`, `SARVAM_TTS_MODEL` (`bulbul:v3`), `SARVAM_TTS_SPEAKER`, `SARVAM_TIMEOUT_MS`. Voices, blend and pacing are no longer env settings; they are the profile. See [configuration](../configuration.md).

## Gotchas

- Because the WAV is scratch, a full tts stage is not needed after a restart; video re-synthesizes missing or stale panels sequentially (parallel was measured no faster and broke cancellation).
- Online engines are billed; do not add unbounded fan-out.
- Sarvam is not offered in the editor yet (plan 19, decision 4); its speaker and model are env settings, so they go in `voiceLabel` themselves.
- `apps/desktop/tools/checks/voiceProfile.check.ts` pins the defaults and normalization; `sarvamTts.check.ts` the splitting/decoding.
