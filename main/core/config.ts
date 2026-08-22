import path from 'path'
import os from 'os'
import { app } from 'electron'
import dotenv from 'dotenv'

/**
 * Runtime config ported from TheNarrator's `app/config.py` (+ `app/chunker/config.py`
 * + `app/thumbnail/config.py`). Only API keys / model names / tuning constants live
 * here — Python's `DATA_DIR`/`STITCHED_DIR`/etc. path management has no equivalent
 * here on purpose: this app's `main/shared/storage` (id-sharded `assets` + the media HTTP
 * server) already replaces that whole layer, so there's nothing left to port for it.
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
  geminiNarrationModel: str('NARRATION_MODEL', 'gemini-3.5-flash'),
  geminiVisionModel: str('VISION_MODEL', 'gemini-3.5-flash-lite'),

  // OpenRouter (any model id with a "/")
  openrouterApiKey: str('OPENROUTER_API_KEY'),
  openrouterBaseUrl: str('OPENROUTER_BASE_URL', 'https://openrouter.ai/api/v1'),
  // Most creative/roleplay finetunes implement neither tool calling nor
  // json_schema, so the schema goes in the prompt and the reply is parsed as
  // text. Set true only for an OpenRouter model you know enforces schemas.
  openrouterNativeSchema: bool('OPENROUTER_NATIVE_SCHEMA', false),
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
  panelVisionBatchSize: num('PANEL_VISION_BATCH_SIZE', 8),
  panelMaxPx: num('PANEL_MAX_PX', 512),

  // TTS (Kokoro ONNX) — voice_tension=0 -> ttsVoiceBase, 1 -> ttsVoiceTension, blended
  ttsVoiceBase: str('TTS_VOICE_BASE', 'am_adam'),
  ttsVoiceTension: str('TTS_VOICE_TENSION', 'am_michael'),
  ttsVoiceDefaultTension: num('TTS_VOICE_DEFAULT_TENSION', 0.5),
  // blend weight = clamp(voiceTension, 0, 1) ** ttsVoiceBlendPower (1 = linear)
  ttsVoiceBlendPower: num('TTS_VOICE_BLEND_POWER', 1.0),
  // Panels synthesized concurrently per chapter — sized against the piscina worker
  // pool the same way Python scales intra_op_num_threads against this value.
  ttsParallelWorkers: num('TTS_PARALLEL_WORKERS', Math.min(4, Math.max(1, Math.floor((os.cpus().length || 4) / 2)))),

  // Story memory
  recentWindow: 20,

  // Pacing & batching
  narrationBatchSize: 20,
  narrationMaxRetries: 3, // narration JSON-generation retries
  // Ceiling on auto-enrolled cast per chapter. The registry is permanent and a
  // wrong entry corrupts identification for every later chapter, so a runaway
  // batch is capped here as well as in the prompt.
  castEnrollMaxPerChapter: num('CAST_ENROLL_MAX_PER_CHAPTER', 6),
  // Candidate panels the narrator may nominate per character. It picks from
  // written facts and cannot see the art, so one id is a coin flip; the
  // enrollment call compares these side by side and may reject all of them.
  castEnrollCandidatePanels: num('CAST_ENROLL_CANDIDATE_PANELS', 5),
  pipelineMaxRetries: 3, // general pipeline stage retries (LLM calls, TTS, video stitch)
} as const

/** YOLO panel-detection tuning, ported from `app/chunker/config.py`. */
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
 * Webtoon scraper tuning, ported from `frontend/src/server/scraper/config.ts`.
 * Path fields (DATA_DIR/PANELS_DIR/OUTPUT_DIR) have no equivalent here for the
 * same reason as elsewhere in this file — main/shared/storage owns that.
 */
export const scraperConfig = {
  imageItemsSelector: '#_imageList img',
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
 * Video stitching, ported from `app/services/video_service.py`. FPS/output
 * resolution are plain module constants in Python too (not `Config.*`
 * tunables) — see main/features/video/kenBurnsGeometry.ts, which hardcodes them
 * the same way rather than importing this module (kept a pure, Electron-free
 * file, matching main/shared/media/panelGeometry.ts's precedent).
 */
export const videoConfig = {
  // Panel clips rendered concurrently per chapter (each spawns its own ffmpeg
  // process) — mirrors Python's `ProcessPoolExecutor()` default of one worker
  // per CPU core.
  parallelRenders: num('VIDEO_PARALLEL_WORKERS', Math.max(1, os.cpus().length || 4)),
} as const

/** `_encode_settings()` — VIDEO_QUALITY=preview trades quality for render speed. */
export function videoEncodeSettings(): { preset: string; crf: number } {
  const preview = str('VIDEO_QUALITY', '').toLowerCase() === 'preview'
  return preview ? { preset: 'ultrafast', crf: 26 } : { preset: 'veryfast', crf: 22 }
}

/** Pollinations thumbnail generation, ported from `app/thumbnail/config.py`. */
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
