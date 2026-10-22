# 21 — Subtitles that are short and on the voice

## The problem

`video/srt.ts` writes ONE cue per narrated panel. Measured on 3,860 voiced panels (dev DB copy, 2026-10-17):

| | median | p90 | max |
|---|---|---|---|
| words per panel | 15 | 27 | 69 |
| characters | 83 | 151 | 395 |
| seconds on screen | 5.2 | 10.0 | 26.2 |

48% of panels don't fit a standard 2 × 42-character subtitle and 27% stay up longer than 7 s, so the cues are walls of
text. The earlier fix, splitting a panel's time by character count, measured 1.2 s median off the voice (the srt.ts
header). Both complaints have the same cause: inside a panel we know the words but not when each is spoken.

## What the research says

- **The rules** ([Netflix English style guide](https://backlothelp.netflix.com/hc/en-us/articles/217350977),
  [BBC guidelines](https://clevercast.com/bbc-subtitling-guidelines)): at most 42 characters a line, 2 lines,
  about 5/6 s to 7 s on screen. Break after punctuation first. Otherwise break before a conjunction or preposition,
  and never between an article and its noun or a first and last name.
- **How tools time them:** they need word or phrase times, from one of three places:
  1. the TTS engine reporting them (ElevenLabs `/with-timestamps`, Kokoro's duration predictor). This is specific to
     each engine, and OpenRouter speech and Sarvam Bulbul don't offer it.
  2. forced alignment of known text against audio (WhisperX/wav2vec2, aeneas, MFA), to about 50–100 ms. That needs
     an extra ML model for each language.
  3. ASR timestamps (Whisper, YouTube auto-sync), which are less accurate and re-transcribe text we already have.
- **Our case is easier than theirs.** We wrote the text, and each panel's audio is clean TTS with no music or noise.
  TTS pauses at punctuation, and those pauses show up as real silence in the samples. The phrase boundaries between
  punctuation are the same places the subtitle rules prefer to break. So silence detection on the waveform finds the
  break points, and that works with any engine.

## Decision

**Engine-independent, no model:** measure the pauses in each panel's waveform when it is voiced, and match the
narration's punctuation to them. Panel boundaries remain the hard anchors (already ~0.07 s). Pauses fix the times
inside a panel. Each step falls back to today's behaviour, never to something worse.

Rejected: per-engine timestamps (each new engine would need its own work), a forced-alignment model (a download, a
worker, English only), and synthesizing phrase by phrase (more paid calls, and it breaks sentence intonation).

## Design

### 1. Measure: `features/tts/speechPauses.ts` (pure)

`findPauses(samples, sampleRate) → [start, end][]`, in seconds:
- 10 ms RMS frames. The silence threshold is relative to the line's own loudness (a share of its p95 RMS), so it
  works the same whatever the engine's level.
- A pause is silence that lasts at least `minPause` (≈ 60 ms) and is not at the edges. Also return `speechStart`
  and `speechEnd`, so leading or trailing silence an engine leaves in is handled.

Called once in `synthesizePanelAudio`, the one place every engine's samples pass through. The result is stored on
`audio_results` as a new nullable JSON column `speech_pauses`. It's a measurement, not cue decisions, so changing the
cue rules later needs no re-voicing. It is replaced together with the row, so stale audio can't keep old pauses.

### 2. Cue building: `features/video/srt.ts` (pure, replaces `cuesFromClips`)

For each panel (cues never cross a panel, because a panel change is a cut):
1. **Phrases:** split the display text (`cleanNarrationText`) after `. ! ? … । , ; : —`.
2. **Time the phrases:** take the phrase breaks in order and give each one the nearest unused pause to where
   character share predicts it. The pause must fall inside a window (±max(0.8 s, 15% of the line)). A break with no
   pause in its window gets the proportional time *between its two neighbouring anchors*, so an error stays local.
3. **Pack:** merge neighbouring phrases into a cue while it stays within 2 × 42 characters and about 6 s. A single
   phrase that is still too long is split at the word nearest its middle, preferring a break before
   and/but/when/as/with/to…, never after the/a/his/her… or between two capitalised words. The time comes from the
   syllable share inside that phrase's measured span. That span is short, so the error is small.
4. **Times:** cue start = phrase start. Cue end = next cue's start (no flicker inside a panel), and the last cue ends
   at the panel's speech end. Minimum 0.83 s. All times are offset by `clip.start + clip.pause`, as today.
5. **Lines:** wrap each cue into ≤ 2 balanced lines at the best break, using the same break preferences.

### 3. Old audio and the fallbacks

- `speech_pauses` null and the scratch wav exists → measure it now and save it (the work is cheap).
- Null and no wav → time the phrases proportionally *inside the panel*. Panel boundaries stay exact, and cues are
  still short. This is no worse than today's timing, and re-voicing the chapter makes it exact.
- No pauses found (very fast speech) → same proportional-in-panel timing.

`subtitles.ts` and the two routers (chapter, range) don't change shape. Range offsets work as before.

## Stages

| # | What | Done when |
|---|---|---|
| 0 | **Gate — measure before building.** `tools/evals/srtTiming.ts`: on ~80 real panels from a DB copy, take Kokoro's exact phoneme durations as ground truth (proven exposable bit-identically by adding `/encoder/Cast_output_0` as an output on a scratch copy: identical audio, frames × 600 = samples) and score the pause-matching estimate at cue break points. The model edit is eval-only and never ships | median < 0.15 s, p90 < 0.35 s. If it fails, stop and revisit (the forced-alignment model is the fallback option) |
| 1 | `speechPauses.ts` + `speech_pauses` column (`pnpm db:generate`) + the call in `synthesizePanelAudio` | `tools/checks/speechPauses.check.ts`: synthetic waveform with known gaps → found within 20 ms; edges ignored |
| 2 | New cue builder in `srt.ts` + line wrapping | `srt.check.ts` rewritten: no cue > 2 × 42 chars, none crosses a panel, monotonic, ≥ 0.83 s; breaks land on supplied pauses; null pauses → proportional within the panel |
| 3 | Lazy measure for legacy rows in `subtitles.ts` | Chapter 31 export: cues readable, spot-checked against the video |

All the cue settings (42 / 2 / 6 s / 0.83 s / minPause / window) go in one `SUBTITLES` const in `srt.ts`.

## Out of scope

Burned-in captions and word-by-word (karaoke) styles. Phrase times are enough for SRT. Add those only if YouTube
shorts styling is asked for.
