import path from 'path'
import os from 'os'
import { app } from 'electron'
import dotenv from 'dotenv'

/**
 * Runtime config: API keys, model names, tuning constants. Storage paths do
 * NOT belong here — main/shared/storage owns those.
 */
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

export const config = {
  // LLM (Gemini) — set GOOGLE_API_KEY or GEMINI_API_KEY
  googleApiKey: str('GOOGLE_API_KEY') || str('GEMINI_API_KEY'),
  defaultLlmProvider: str('DEFAULT_LLM_PROVIDER', 'gemini'),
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
  geminiVisionModel: str('VISION_MODEL', 'gemini-3.5-flash-lite'),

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

  // Ollama (alt provider)
  ollamaBaseUrl: str('OLLAMA_BASE_URL', 'https://ollama.com/'),
  ollamaApiKey: str('OLLAMA_API_KEY'),
  ollamaModel: str('OLLAMA_MODEL', 'deepseek-v4-flash:cloud'),

  // OpenAI (fallback only, when Gemini returns 503/UNAVAILABLE)
  openaiApiKey: str('OPENAI_API_KEY'),
  openaiFallbackEnabled: bool('OPENAI_FALLBACK_ENABLED', false),
  openaiFallbackModel: str('OPENAI_FALLBACK_MODEL', 'gpt-4o-mini'),

  // Pollinations (thumbnail background image)
  pollinationsApiKey: str('POLLINATIONS_API_KEY'),

  // Panel vision (Gemini)
  panelVisionBatchSize: num('PANEL_VISION_BATCH_SIZE', 6),
  // Panel WIDTH sent to vision (not a square box — see encodePanelImage). Width
  // is what makes speech-bubble text and tails legible; at the old 512-square
  // fit, tall panels reached the model as little as 110px wide.
  panelMaxPx: num('PANEL_MAX_PX', 768),

  // TTS (Kokoro ONNX) — voice_tension=0 -> ttsVoiceBase, 1 -> ttsVoiceTension, blended
  ttsVoiceBase: str('TTS_VOICE_BASE', 'am_adam'),
  ttsVoiceTension: str('TTS_VOICE_TENSION', 'am_michael'),
  ttsVoiceDefaultTension: num('TTS_VOICE_DEFAULT_TENSION', 0.5),
  // blend weight = clamp(voiceTension, 0, 1) ** ttsVoiceBlendPower (1 = linear)
  ttsVoiceBlendPower: num('TTS_VOICE_BLEND_POWER', 1.0),
  // Panels synthesized concurrently per chapter — sized against the piscina worker
  // pool, which scales its ONNX thread count against this value.
  ttsParallelWorkers: num('TTS_PARALLEL_WORKERS', Math.min(4, Math.max(1, Math.floor((os.cpus().length || 4) / 2)))),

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
  // Ceiling on auto-enrolled cast per chapter. The registry is permanent and a
  // wrong entry corrupts identification for every later chapter, so a runaway
  // batch is capped here as well as in the prompt.
  castEnrollMaxPerChapter: num('CAST_ENROLL_MAX_PER_CHAPTER', 6),
  // Candidate panels the narrator may nominate per character. It picks from
  // written facts and cannot see the art, so one id is a coin flip; the
  // enrollment call compares these side by side and may reject all of them.
  castEnrollCandidatePanels: num('CAST_ENROLL_CANDIDATE_PANELS', 5),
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
  // Panel clips rendered concurrently per chapter (each spawns its own ffmpeg
  // process) — one per CPU core.
  parallelRenders: num('VIDEO_PARALLEL_WORKERS', Math.max(1, os.cpus().length || 4)),
} as const

/** `_encode_settings()` — VIDEO_QUALITY=preview trades quality for render speed. */
export function videoEncodeSettings(): { preset: string; crf: number } {
  const preview = str('VIDEO_QUALITY', '').toLowerCase() === 'preview'
  return preview ? { preset: 'ultrafast', crf: 26 } : { preset: 'veryfast', crf: 22 }
}

/** Pollinations thumbnail generation. */
export const thumbnailConfig = {
  pollinationsBase: 'https://gen.pollinations.ai',
  imageModel: 'flux',
  width: 1280,
  height: 720,
  // Pollinations' backing FLUX workflow errors past ~1000 chars in the prompt
  // (empirically ~1012 OK, ~1020 fails) — stay well under that line.
  maxUrlChars: 850,
  topPanelFacts: 12,
  styleSuffix:
    'Cinematic webtoon recap thumbnail, dramatic lighting, high contrast, ' +
    'rich color, no readable text, no watermark, no logo, no UI.',
} as const
