import path from 'path'
import os from 'os'
import { app } from 'electron'
import dotenv from 'dotenv'

/**
 * Runtime config: API keys, model names, tuning constants. Storage paths do
 * NOT belong here — main/shared/storage owns those.
 */
// Packaged: app.getAppPath() is inside the read-only app.asar, so keys come
// from userData/.env (next to app.db). First file loaded wins — dotenv never
// overwrites — and real env vars beat both. Dev skips userData on purpose: this
// runs before background.ts moves userData to its "(development)" folder.
if (app.isPackaged) dotenv.config({ path: path.join(app.getPath('userData'), '.env') })
dotenv.config({ path: path.join(app.getAppPath(), '.env') })

function str(name: string, fallback = ''): string {
  return (process.env[name] ?? fallback).trim()
}

function num(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isFinite(n) ? n : fallback
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase()
  if (!raw) return fallback
  return ['1', 'true', 'yes'].includes(raw)
}

/**
 * The language the finished video is NARRATED in: 'en' or 'hi'.
 *
 * One selector with two consumers — the narrate prompt and Bulbul's
 * `language_code` — because those two disagreeing is the entire failure mode:
 * an en-IN voice mangling Devanagari, or a Hindi voice spelling out English.
 *
 * Only `narrate` switches language. Vision facts, story memory and the tag pass
 * all stay English; tag returns segment ranges and never writes words, so the
 * Hindi prose reaches TTS exactly as the narrator wrote it.
 *
 * Requires TTS_PROVIDER=sarvam for anything but 'en' — Kokoro's voices are
 * English-only, and it would read Devanagari as noise.
 *
 * Hoisted out of the object below because `sarvamTtsLanguage` derives from it,
 * and an object literal cannot reference its own fields.
 */
const narrationLanguage = str('NARRATION_LANGUAGE', 'en').toLowerCase()

export const config = {
  narrationLanguage,
  // LLM (Gemini) — set GOOGLE_API_KEY or GEMINI_API_KEY
  googleApiKey: str('GOOGLE_API_KEY') || str('GEMINI_API_KEY'),
  // Env-overridable so a single stage can be pointed at another provider for
  // A/B runs without touching code. A model id containing "/" routes to
  // OpenRouter (see isOpenRouterModel); anything else goes to Gemini — so
  // NARRATION_MODEL=sao10k/l3-8b-stheno-v3.2 swaps narration alone and leaves
  // vision on Gemini, which is what a like-for-like comparison needs.
  // Since NARRATE_MODEL split the prose pass off, this is effectively the
  // TAG model: the schema-enforced attribution pass, plus story-memory
  // summarisation. It must support structured output; narrate need not.
  geminiNarrationModel: str('NARRATION_MODEL', 'gemini-3.5-flash'),
  // The narrate node alone. It returns plain prose — no schema, no tool calls —
  // so it is the one stage free to run on a model picked purely for how it
  // writes, while `tag` stays on something that can hold a JSON schema.
  // Empty = use NARRATION_MODEL for both.
  narrateModel: str('NARRATE_MODEL'),
  // Reasoning effort for narrate, DEFAULT OFF — narrate is the stage most
  // likely to run a creative model, and most of those (cydonia, unslopnemo,
  // euryale) do not implement `reasoning`. Because the OpenRouter client also
  // sends `provider.require_parameters`, asking for it there filters out every
  // host and the call fails as a routing error rather than a clear one. Set
  // this only for a model whose catalogue entry lists reasoning support.
  narrateThinkingLevel: str('NARRATE_THINKING_LEVEL').toLowerCase(),
  geminiVisionModel: str('VISION_MODEL', 'z-ai/glm-5.3-flash'),

  // Cast resolution: names a chapter's face groups from its prose. Empty =
  // NARRATION_MODEL. Unlike every other cast call this one is TEXT-ONLY — the
  // groups are already decided by vector — so it does NOT need a multimodal
  // model, and cheap text-only finetunes are in play here.
  castResolveModel: str('CAST_RESOLVE_MODEL'),
  // Sarvam (any model id starting with "sarvam-", e.g. sarvam-105b).
  //
  // Its chat API is OpenAI-compatible, so it rides the ChatOpenAI client that
  // is already here with a different baseURL — there is no JS LangChain
  // package for it (`langchain-sarvam` is Python-only), and none is needed.
  // TEXT ONLY: sarvam-105b takes no images, and "Sarvam Vision" is a
  // document-OCR job API, not a VLM — so VISION_MODEL must stay elsewhere.
  sarvamApiKey: str('SARVAM_API_KEY'),
  sarvamBaseUrl: str('SARVAM_BASE_URL', 'https://api.sarvam.ai/v1'),
  // Per-request deadline. Set explicitly because leaving it to the default is
  // not a bounded wait: on the ch35 run three Sarvam requests hung, two at
  // ~301s and one for 4,935,599ms — 82 minutes — which stalled the whole
  // chapter behind a connection that was never coming back. A hung request has
  // to become a failed one so `callWithRetry` can retry it.
  //
  // 300s rather than something tighter: a legitimate batch measured 277s of
  // genuine generation, so a shorter deadline would kill real work.
  sarvamTimeoutMs: num('SARVAM_TIMEOUT_MS', 300_000),
  // sarvam-105b has ALWAYS-ON reasoning and no way to disable it, so this is
  // not the optional knob `thinkingLevel` is everywhere else — it is required.
  //
  // Measured against the live API, 2026-09-26: with no `reasoning_effort`, the
  // prompt "Name one colour and one animal" under a two-field JSON schema spent
  // the entire default 2048-token output budget on reasoning and returned
  // `content: null`, `finish_reason: "length"`. At 'low' the same call answered
  // correctly in 972 tokens. Unset, EVERY structured call in this app comes
  // back empty — which llmService reads as isSchemaIgnored and burns its
  // retries and a repair call on before failing the batch.
  sarvamReasoningEffort: str('SARVAM_REASONING_EFFORT', 'low').toLowerCase(),
  // Output cap. Set as high as the API physically allows, because the
  // always-on reasoning preamble is billed against the SAME budget as the
  // answer and there is no way to turn it off.
  //
  // It CANNOT be set to the model's 128000: that number is the whole context
  // window, shared with the prompt. The API rejects `prompt + max_tokens >
  // 128000` outright ("128008 exceeds the model context window"), so any value
  // here is really a bet on the largest prompt the app will ever send.
  // 96000 leaves 32000 tokens of input headroom — 2.6x the largest prompt
  // observed here (~12k narrate, ~18k thumbnail digest).
  //
  // Sized this way because every smaller value failed, measured 2026-09-26:
  //   2048  (Sarvam's default) — trivial prompt returns null content
  //   8192  — real narrate batches returned `out=8192` exactly, EMPTY
  //   32768 — 4 of 7 calls still died on the ceiling mid-chapter
  // A batch that hits the cap does not come back short, it comes back EMPTY,
  // and those panels get no narration at all. Unused tokens are not billed, so
  // the headroom costs nothing and the failure it prevents is silent.
  sarvamMaxTokens: num('SARVAM_MAX_TOKENS', 96000),

  // OpenRouter (any model id with a "/")
  openrouterApiKey: str('OPENROUTER_API_KEY'),
  openrouterBaseUrl: str('OPENROUTER_BASE_URL', 'https://openrouter.ai/api/v1'),
  // Hosts to keep out of routing regardless of what the catalogue advertises.
  //
  // `modelrun`: verified on 2026-08-24 against the OpenRouter usage dashboard —
  // every minimax-m3 vision batch routed there returned exactly 6 output tokens
  // (`{"panels":[]}`) for a ~9,700-token image request, at 1.4-6.9 tok/s, while
  // the identical schema on Together returned full results at 34-98 tok/s. It is
  // broken for image+schema requests specifically. Nothing in the catalogue
  // exposes this — it reports status 0 (healthy), and throughput/latency are
  // null — so it cannot be detected automatically and has to be named.
  // Comma-separated; set OPENROUTER_DENY_PROVIDERS='' to disable entirely.
  openrouterDenyProviders: str('OPENROUTER_DENY_PROVIDERS', 'modelrun')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  // Preferred host order. OpenRouter keeps a prompt cache PER HOST and only
  // starts sticky-routing after a request that actually hit one, so a model
  // fanned across 20+ hosts can load-balance forever without ever warming a
  // cache: measured 0% cache across 136k narration tokens while vision, pinned
  // to 3 hosts by structured-output filtering, reached 59%. Naming a host here
  // makes it first choice; fallbacks stay on, so a host being down still routes.
  openrouterPreferProviders: str('OPENROUTER_PREFER_PROVIDERS')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  geminiNarrationThinkingLevel: str('GEMINI_NARRATION_THINKING_LEVEL', 'low').toLowerCase(),

  // Panel vision (Gemini)
  panelVisionBatchSize: num('PANEL_VISION_BATCH_SIZE', 6),
  // Panel WIDTH sent to vision (not a square box — see encodePanelImage). Width
  // is what makes speech-bubble text and tails legible; at the old 512-square
  // fit, tall panels reached the model as little as 110px wide.
  panelMaxPx: num('PANEL_MAX_PX', 768),

  // Which TTS backend synthesizes a panel: 'kokoro' (local ONNX, free) or
  // 'sarvam' (Bulbul v3 over REST, paid per character).
  //
  // Defaults to kokoro, and ONLY an explicit TTS_PROVIDER=sarvam moves it.
  // This used to infer 'sarvam' from the mere presence of SARVAM_API_KEY,
  // which was wrong twice over: holding a key is not the same as wanting to
  // spend it, and it made a paid remote backend switch itself on during
  // unrelated work. A billing change should need someone to ask for it.
  ttsProvider: str('TTS_PROVIDER', 'kokoro').toLowerCase(),
  sarvamTtsModel: str('SARVAM_TTS_MODEL', 'bulbul:v3'),
  // Bulbul speaker names are case-sensitive and lowercase. `varun` is the deep
  // dramatic male voice, the nearest match to the am_adam/am_michael pair this
  // replaces. Bulbul has no voice BLENDING, so `voice_tension` — which picks a
  // Kokoro mix — has no effect on this path; only pace carries over.
  sarvamTtsSpeaker: str('SARVAM_TTS_SPEAKER', 'varun'),
  // Bulbul's language code. Derived from narrationLanguage below so ONE knob
  // moves both halves — a Hindi voice reading English narration, or the
  // reverse, is the failure this avoids. Override only to pair a language code
  // with narration the model wrote in something else.
  sarvamTtsLanguage: str('SARVAM_TTS_LANGUAGE') || `${narrationLanguage}-IN`,

  // TTS (Kokoro ONNX) — voice_tension=0 -> ttsVoiceBase, 1 -> ttsVoiceTension, blended
  ttsVoiceBase: str('TTS_VOICE_BASE', 'am_adam'),
  ttsVoiceTension: str('TTS_VOICE_TENSION', 'am_michael'),
  ttsVoiceDefaultTension: num('TTS_VOICE_DEFAULT_TENSION', 0.5),
  // blend weight = clamp(voiceTension, 0, 1) ** ttsVoiceBlendPower (1 = linear)
  ttsVoiceBlendPower: num('TTS_VOICE_BLEND_POWER', 1.0),
  // Panels synthesized concurrently per chapter — one Kokoro session each, and
  // each session is pinned to ONE ONNX thread (see workerPool/SessionTuning).
  // That pairing is the point: sessions left at ORT's default thread count each
  // size their pool to the whole machine and then fight. Measured over 24
  // synths — 4 sessions at default threads 17.2s, 8 at one thread each 10.4s,
  // 16 at one thread each 11.0s. So it saturates around 8, and the weights are
  // memory-mapped, so the extra sessions are nearly free in RAM.
  // One core is deliberately left over. At cores-wide the pool takes the whole
  // machine, and everything that shares this process starves with it — the
  // panel crops the gallery asks for, the ffmpeg passes, the IPC that feeds the
  // UI. That is the "the app goes unresponsive during TTS" case, and it costs
  // very little to avoid: the measurements above show throughput flattening
  // around 8 workers anyway, so the last core buys latency nowhere else.
  ttsParallelWorkers: num('TTS_PARALLEL_WORKERS', Math.min(8, Math.max(1, (os.cpus().length || 4) - 1))),
  // Kokoro is deliberately NOT on the default GPU cascade — it measured 24-40%
  // SLOWER on WebGPU than on CPU (40/70/120 tokens), because its graph is 2,337
  // mostly-small sequential nodes and is bound by per-node dispatch, not
  // throughput. Left as a knob because that reasoning is hardware-specific: a
  // machine with a real CUDA device is worth re-measuring, and
  // TTS_EXECUTION_PROVIDERS=cuda,cpu is how you try it.
  ttsExecutionProviders: str('TTS_EXECUTION_PROVIDERS', 'cpu')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  // Story memory
  recentWindow: 20,
  // Chapters kept as full detailed summaries before being folded/compressed
  // into the rolling series totalSummary (storyMemory.ts finalizeChapter).
  // Was hardcoded to 2 detailed prior chapters with immediate compression of
  // everything older; K widens the detailed window and delays compression.
  narrationMemoryTierChapters: num('NARRATION_MEMORY_TIER_CHAPTERS', 3),

  // Pacing & batching
  narrationBatchSize: 20,
  // Target words per panel for the narrate pass — the length dial for the whole
  // video, because a panel is held on screen exactly as long as its line takes
  // to speak. Measured on one 62-panel chapter at Kokoro's ~164 wpm: 22 words
  // per panel produced 8.4 minutes, so ~13 lands near 5. Raise it for a slower,
  // fuller telling; lower it for a tighter cut.
  narrationWordsPerPanel: num('NARRATION_WORDS_PER_PANEL', 13),
  pipelineMaxRetries: 3, // general pipeline stage retries (LLM calls, TTS, video stitch)
  // How many times a structured call may come back schema-invalid before giving
  // up on native enforcement and switching to schema-in-prompt. Deliberately
  // lower than pipelineMaxRetries: those retries exist for TRANSPORT failures,
  // where waiting helps. A schema violation is not transient — with routing
  // pinned to hosts that enforce the schema (see openrouterRouting.ts), a
  // re-send mostly re-buys the same answer, and each one costs a full image
  // batch. Two attempts, then the fallback that has never failed.
  structuredValidationAttempts: num('STRUCTURED_VALIDATION_ATTEMPTS', 2),
} as const

/**
 * Cast identification (`castId`). `ONNX_EXECUTION_PROVIDERS` still overrides
 * everything here — main/ml/session.ts reads that straight off `process.env`,
 * because the worker threads that open the sessions cannot import this module
 * (it imports electron). The per-stage values below reach the workers the same
 * way Kokoro's do: resolved on the main thread in ml/workerPool.ts and handed
 * over in `workerData`.
 */
export const castConfig = {
  /** yolov8x6_animeface is a P6 model trained at 1280; 640 halves its small-face recall. */
  faceImgsz: num('CAST_FACE_IMGSZ', 1280),
  faceConf: num('CAST_FACE_CONF', 0.5),
  faceIou: num('CAST_FACE_IOU', 0.5),
  /** Detectors hug the face; hair carries identity. Measured better than 0.12. */
  faceMargin: num('CAST_FACE_MARGIN', 0.28),
  // Average-linkage cut for "these faces are one person" within a chapter.
  //
  // MEASURED, replacing the greedy pass's unmeasured 0.5. Sweep over
  // morgana-and-oz #1 (evals/grouping-eval.ts, 73 faces / 28 labelled),
  // purity x completeness:
  //   0.35  0.923 x 0.867    0.40  0.933 x 0.747
  //   0.45  1.000 x 0.719    0.50  1.000 x 0.669    0.60  1.000 x 0.606
  // 0.35 wins on product but merges two identities. 0.45 is the loosest cut
  // with NO impure group, and it beats 0.50 on completeness at the same
  // purity — so it is not a trade, just a better number. Precision first is
  // the bias everywhere in this feature (see triageFace): a wrong merge
  // poisons a centroid permanently, a split group costs one extra click.
  groupSim: num('CAST_GROUP_SIM', 0.45),
  // Shorter side, in panel pixels, below which a detection is recorded but not
  // identified. The encoder sees every crop upscaled to 224, so a 20px face
  // arrives as mush that can still win a runner-up gap by chance — an
  // unnamed background face is the honest answer and the cheaper one.
  minFacePx: num('CAST_MIN_FACE_PX', 32),
  // Panels whose crop + encode may be in flight while a detector pass runs.
  // `session.run()` holds its worker thread outright, so this is what overlaps
  // the CPU-side work with it; more than a couple just queues on the one
  // detector session and holds extra decoded panels in memory.
  panelConcurrency: num('CAST_PANEL_CONCURRENCY', 2),
  // Empty = the default cascade in ml/session.ts (cuda → webgpu → cpu). The GPU
  // is worth ~1.7x here (1.33s vs 2.27s per panel measured) and stays the
  // default: a session that misbehaves at RUN time now drops itself to cpu
  // (ManagedSession) instead of taking the app down, so the optimistic default
  // is no longer a gamble. CAST_EXECUTION_PROVIDERS=cpu skips the attempt
  // entirely on a machine already known to be bad at it.
  executionProviders: str('CAST_EXECUTION_PROVIDERS', '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  // ORT otherwise sizes its intra-op pool to every core and pins the machine at
  // 100% for the length of the stage. Two cores left over is what keeps the UI
  // (and the rest of the desktop) scheduled. Applies to the CPU path only.
  onnxThreads: num('CAST_ONNX_THREADS', Math.max(1, (os.cpus().length || 4) - 2)),
  // Idle gap left after each cast inference (ml/inferenceQueue.ts). On a laptop the GPU
  // running the 1280² face pass is also the one drawing the desktop, and
  // back-to-back Dawn compute submissions starve the compositor — the machine
  // stops responding for the whole stage, not for one inference. This hands the
  // GPU back between panels: a few frames get drawn, the desktop stays usable,
  // and the stage pays ~10% wall time. Raise it if the UI still stutters, set 0
  // to run flat out.
  // ponytail: fixed pause, not a scheduler. A real fix would be GPU priority /
  // preemption, which onnxruntime-node exposes no knob for.
  gpuBreathMs: num('CAST_GPU_BREATH_MS', 150),
} as const

/** YOLO panel-detection tuning. */
export const chunkerConfig = {
  yoloWindowHeight: 4000,
  yoloStride: 2000,
  yoloImgsz: 512,
  yoloConf: 0.6,
  yoloIouThresh: 0.3,
  yoloIosThresh: 0.6,
  minPanelHeight: 100,
  edgeClipMargin: 15,
  // gap-detector fallback, for regions YOLO misses
  gapRowStdThresh: 15,
  minGapHeight: 10,
  minUncoveredHeight: 200,
} as const

/**
 * Webtoon scraper tuning.
 * Path fields (DATA_DIR/PANELS_DIR/OUTPUT_DIR) have no equivalent here for the
 * same reason as elsewhere in this file — main/shared/storage owns that.
 */
export const scraperConfig = {
  imageItemsSelector: '#_imageList img',
  // Per-host override for sites whose reader markup doesn't match the
  // Webtoons-shaped default selector above.
  hostImageSelectors: {
    'mgeko.cc': '#chapter-reader img[id^="image-"]',
  } as Record<string, string>,
  viewport: { width: 1280, height: 900 },
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  pageLoadWait: 3000,
  scrollDelay: 80,
  scrollStep: 600,
  imageLoadWait: 60000,
  downloadConcurrency: 3,
  downloadTimeout: 15000,
  downloadRetries: 3,
  stitchBackground: { r: 255, g: 255, b: 255, alpha: 1 } as const,
  panelGap: 0,
} as const

/**
 * Video stitching. FPS and output resolution are deliberately NOT here —
 * kenBurnsGeometry.ts hardcodes them to stay pure and Electron-free, the same
 * reason panelGeometry.ts takes its thresholds as parameters.
 */
export const videoConfig = {
  // Panel clips rendered concurrently per chapter, each its own ffmpeg process.
  //
  // Capped at 8 rather than one per core: measured over 16 clips, throughput is
  // flat from 8 concurrent upward (8: 15.39s, 12: 15.30s, 16: 15.31s) once each
  // ffmpeg is held to one filter thread, so the extra processes buy nothing and
  // each one holds decoded 1080p frames. The thread pinning is the half that
  // actually matters — see CONCURRENT_FFMPEG_FLAGS.
  parallelRenders: num('VIDEO_PARALLEL_WORKERS', Math.min(8, Math.max(1, os.cpus().length || 4))),
} as const

/** `_encode_settings()` — VIDEO_QUALITY=preview trades quality for render speed. */
export function videoEncodeSettings(): { preset: string; crf: number } {
  const preview = str('VIDEO_QUALITY', '').toLowerCase() === 'preview'
  return preview ? { preset: 'ultrafast', crf: 26 } : { preset: 'veryfast', crf: 22 }
}

/** Pollinations thumbnail generation. */
export const thumbnailConfig = {
  // OpenRouter's IMAGE endpoint (POST /api/v1/images), not chat completions —
  // see features/thumbnail/openrouterImage.ts.
  //
  // Chosen by bake-off, 2026-08-29: one identical three-beat prompt across five
  // models, scored on whether the frame staged all three beats, stayed
  // full-bleed, and rendered the quoted title.
  //   seedream-5-0-pro   $0.045  all beats, cinematic depth, clean text  <- default
  //   openai/gpt-image-2 $0.034  all beats, clean text, slightly flatter <- cheapest good one
  //   qwen-image-3-pro   $0.040  all beats, clean text, flat background
  //   gemini-3.1-flash-image $0.067  flat vector-ish art, 2x the price
  //   flux.2-max         $0.100  good art but rendered NO text at all
  // FLUX is the one to avoid here specifically because it drops the title.
  //
  // Second round, same day, with a reference image attached and the prompt's
  // identity-only style override: seedream held the face, the puff sleeves, the
  // corset and the pendant while rendering fully painted rather than in the
  // source's flat cel style — the override works. gpt-image-2 matched identity
  // just as well but drifted into cleavage emphasis on an identical prompt,
  // which is why it is not the default despite being cheaper.
  imageModel: str('THUMBNAIL_IMAGE_MODEL', 'bytedance-seed/seedream-5-0-pro'),
  // Writes the image prompt from the panel crops. Empty = VISION_MODEL. This
  // one MUST be multimodal — it is handed the images.
  promptModel: str('THUMBNAIL_PROMPT_MODEL'),
  // Picks which moment the thumbnail sells. Deliberately a SEPARATE knob from
  // promptModel, and deliberately not the vision model: the digest is pure
  // text, so this step never needed to be multimodal, and pointing it at
  // VISION_MODEL only meant it inherited whatever cheap tier vision runs on.
  //
  // Observed 2026-08-29 on 'Chapters 13-18': running on gemini-3.5-flash-lite
  // it skipped "a bullet catches her mid-air, blood arcing across the room"
  // (ch16, mid-range, and confirmed present in the digest) in favour of a
  // hacking beat from ch18 — the end of the context. It is a 180-beat ranking
  // problem over ~18k tokens and the cheapest tier answers it in 2s and 200
  // output tokens. Give it a model that can actually weigh them.
  hookModel: str('THUMBNAIL_HOOK_MODEL', 'gemini-3.5-flash'),
  hookThinkingLevel: str('THUMBNAIL_HOOK_THINKING', 'medium').toLowerCase(),
  width: 1280,
  height: 720,
  // Panel crops sent to the PROMPT WRITER, which reads them for what the
  // characters look like.
  refPanels: num('THUMBNAIL_REF_PANELS', 3),
  // Whether those same crops also go to the IMAGE model as `input_references`.
  // This is a real trade-off with no free side:
  //   ON  — the face and wardrobe come out much closer to the source, because
  //         the model is conditioned on the art rather than on a description
  //         of it. It also pulls the rendering toward the source's own line
  //         work, which is the part that makes a thumbnail a derivative of the
  //         webtoon rather than its own artwork.
  //   OFF — identity is carried only by the character sheet in the prompt, so
  //         it drifts, but the output is unambiguously its own illustration.
  // The prompt carries an explicit style-override either way (see prompts.ts),
  // which mitigates but does not eliminate the pull.
  sendReferences: bool('THUMBNAIL_SEND_REFERENCES', true),
  // Panels per chapter summarised into the hook-picking digest. A range can be
  // 6+ chapters of 60 panels, which is far more than the pick needs.
  digestPanels: num('THUMBNAIL_DIGEST_PANELS', 30),
} as const
