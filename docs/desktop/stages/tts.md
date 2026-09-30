# TTS (text-to-speech)

Voices each narrated panel to a WAV, records its duration and pause (which set clip timing in the video), and re-synthesizes on demand when the scratch WAV is missing. A [pipeline](../pipeline.md) stage after `narration`.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/tts/tts.ts` | `ttsStage`: bounded worker loop over the chapter's narration rows. |
| `apps/desktop/main/features/tts/ttsSynth.ts` | `synthesizeWaveform`, `synthesizePanelAudio`, `ensurePanelAudio`, `synthesizePanelAudioWithRetry`, `synthesizeAdHocAudio`, `panelAudioPath`. |
| `apps/desktop/main/features/tts/sarvamTts.ts` | Bulbul v3 over one REST POST. |
| `apps/desktop/main/features/tts/ttsText.ts` | TTS-only text transforms: `expandTitlesForSpeech`, `splitForTts`, `transformProsody`. |
| `apps/desktop/main/ml/workers/kokoro.worker.ts` | Piscina worker: phonemize, tokenize, blend voices, ONNX inference, trim silence. |
| `apps/desktop/main/ml/workerPool.ts` | `getKokoroPool()`. |
| `apps/desktop/main/shared/media/wav.ts` | PCM16 WAV encode/decode. |
| `apps/desktop/main/shared/db/repository/audioResults.ts` | `audio_results`. |
| `apps/desktop/main/core/config.ts` | `ttsProvider`, voice settings, `ttsParallelWorkers`, Sarvam settings. |

## What it does

For each latest `narration_results` row of the chapter it produces a 24 kHz mono WAV and one `audio_results` row: `voice` (which backend and voice made it), `speed`, `appliedPause`, `durationSeconds`. The video stage times every clip as `pause + audio duration` from that row, so **the duration in the row, not the narration text, drives video length**.

## Panel audio is scratch, not an asset

WAVs land in `storage/tmp/panel-<id>.wav` (`panelAudioPath`, derived from the id; no column stores it), wiped at startup. Only metadata is durable. `ensurePanelAudio(panelId)` returns the path, **re-synthesizing from `narration_results`** if the file is gone (everything needed is stored), so the video stage and the localhost `/audio/<panelId>` route both work after a restart. Concurrent callers for one panel share a single in-flight synthesis: an `<audio>` element fires several range requests while the first is synthesizing, and each would otherwise pay for a Sarvam call. The media server receives this function by injection (`startMediaServer({panelAudio})`), never by import (`shared/` cannot import `features/`).

Files are written to a temp path and renamed, so ffmpeg or the server never opens a half-written WAV.

## Two backends behind `synthesizeWaveform`

`config.ttsProvider` (`TTS_PROVIDER`, default `kokoro`; only an explicit `sarvam` switches, because holding a key is not consent to spend money):

| | Kokoro | Sarvam Bulbul v3 |
|---|---|---|
| Where | local ONNX in a piscina pool | REST `POST https://api.sarvam.ai/text-to-speech` |
| Cost | free | per character |
| Voice | blends `TTS_VOICE_BASE` (am_adam) and `TTS_VOICE_TENSION` (am_michael) by `voiceTension ** blendPower` | one speaker (`SARVAM_TTS_SPEAKER`, default `varun`); **no blending**, so `voice_tension` does nothing, only `pace` carries over (clamped 0.5-2) |
| Limit | phoneme length 510; long text split at sentences, 200 ms gap, in the worker | 2500 chars per request; `splitForTts` splits at sentence ends (also danda), hard-cuts an over-long sentence rather than dropping it, concatenates the decoded WAVs |
| Key | none | `getApiKey('sarvam')` (Settings), fetch not the SDK: it is one POST |

Both return `{samples, sampleRate}` at 24 kHz, which is why nothing downstream (WAV encoder, duration, clip timing, audio mix) knows about the swap. Input text goes through `cleanNarrationText` -> `expandTitlesForSpeech` ("Mr." -> "Mister"; the period made Kokoro's phonemizer insert a false pause) -> `transformProsody`. Empty text yields a one-sample near-silent clip.

Language: `NARRATION_LANGUAGE` drives Bulbul's `language_code` (`<lang>-IN`, overridable via `SARVAM_TTS_LANGUAGE`); a Hindi voice reading English is the failure that single knob prevents.

## Stage flow (`ttsStage`)

1. Load the chapter's latest narration rows; return if none.
2. Run with `min(ttsParallelWorkers, rows)` workers pulling from a shared queue. **The cap is enforced here**, not by piscina's `maxThreads`: that only worked while Kokoro was the sole backend; Sarvam has no pool, so a `Promise.all` would open 60+ concurrent metered requests.
3. Per row `synthesizePanelAudioWithRetry`: up to `pipelineMaxRetries` (3) attempts with `attempt * 1000` ms backoff (instant retries would just spend the same 429 three times). After the last attempt it **logs and returns** rather than throwing, so one bad panel does not abort the stage. `cancelled` rethrows.
4. Empty narration still synthesizes near-silence and takes a hold pause (`applyChunkPacing(..., '')` skip values), but those panels never reach video (`planClips` cuts them).
5. Progress `n/total panels`.

No "already synthesized" check: every stage reprocesses its input set; resume is at stage level via `jobs`.

## Kokoro pool sizing

`ttsParallelWorkers` = `TTS_PARALLEL_WORKERS` or `min(8, cpus-1)`. One session per worker, each pinned to one ONNX thread (`intraOpNumThreads: 1`); default-thread sessions each size their pool to the machine and fight. Measured over 24 synths: 4 sessions at default threads 17.2 s, 8 at one thread 10.4 s, 16 at one thread 11.0 s. Weights are memory-mapped so extra sessions are nearly free in RAM (8 sessions 1.51 GB vs 4 at 1.48 GB). One core is left free so crops, ffmpeg and IPC do not starve ("app unresponsive during TTS"). Kokoro is deliberately not on the GPU cascade (24-40% slower on WebGPU); `TTS_EXECUTION_PROVIDERS=cuda,cpu` to re-measure on real CUDA.

## Config

`TTS_PROVIDER`, `TTS_VOICE_BASE`, `TTS_VOICE_TENSION`, `TTS_VOICE_DEFAULT_TENSION` (0.5), `TTS_VOICE_BLEND_POWER` (1.0), `TTS_PARALLEL_WORKERS`, `TTS_EXECUTION_PROVIDERS`, `SARVAM_TTS_MODEL` (`bulbul:v3`), `SARVAM_TTS_SPEAKER`, `SARVAM_TTS_LANGUAGE`, `NARRATION_LANGUAGE`. See [configuration](../configuration.md). Pacing numbers live with narration ([narration](./narration.md)).

## UI

No view of its own. Audio plays in `NarrationView`/the editor via `panelAudioUrl` (`/audio/<panelId>`), and durations feed the editor timeline.

## Gotchas

- `ttsSynth.ts` header still names `main/pipeline/narrationRefresh.ts`; the file is `features/narration/narrationRefresh.ts`.
- Because the WAV is scratch, a full tts stage is not needed after a restart; video re-synthesizes missing panels sequentially (parallel was measured no faster and broke cancellation).
- Sarvam calls are billed; do not add unbounded fan-out.
- `apps/desktop/tools/checks/sarvamTts.check.ts` pins the splitting/decoding; `ml/ttsPunct.check.mjs` is a standalone punctuation script.
