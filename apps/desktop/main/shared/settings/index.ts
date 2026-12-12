import * as settingsRepo from '../db/repository/appSettings'
import { openSecret, sealSecret, type StoredSecret } from './secrets'
import { DEFAULT_VISION_IMAGE_LAYOUT, VISION_IMAGE_LAYOUTS, type VisionImageLayout } from '../media/sheetLayout'
import { DEFAULT_PERFORMANCE_MODE, isPerformanceMode, setPerformanceMode, type PerformanceMode } from './performance'
import {
  LLM_PROVIDERS,
  MODEL_SLOTS,
  PROVIDER_LABELS,
  PROVIDERS,
  SLOT_IDS,
  THINKING_LEVELS,
  type ModelChoice,
  type ModelSlot,
  type Provider,
} from './slots'

export * from './slots'

/**
 * Which provider, model and thinking level each stage runs, and the API keys
 * for each provider — edited in Settings, stored in `app_settings`.
 *
 * Read on every call rather than cached: a stage resolves its model when it
 * starts, so a change made mid-run applies from the next stage without a
 * restart, and there is no cache to invalidate. `.env` is deliberately NOT a
 * fallback — one source of truth, and a missing setting fails loudly with
 * where to fix it.
 */

const modelKey = (slot: ModelSlot) => `model.${slot}`
const apiKeyKey = (provider: Provider) => `apiKey.${provider}`

function readChoice(slot: ModelSlot): ModelChoice | null {
  const raw = settingsRepo.getSetting(modelKey(slot))
  if (!raw) return null
  const parsed = JSON.parse(raw) as Partial<ModelChoice>
  if (!parsed.model || !(LLM_PROVIDERS as readonly unknown[]).includes(parsed.provider)) return null
  const thinking = THINKING_LEVELS.includes(parsed.thinking as ModelChoice['thinking']) ? parsed.thinking! : 'off'
  return { provider: parsed.provider as ModelChoice['provider'], model: parsed.model, thinking }
}

export class SettingsError extends Error {}

/** The model a slot runs. Throws, naming where to fix it, when none is chosen. */
export function getModelChoice(slot: ModelSlot): ModelChoice {
  const choice = readChoice(slot)
  if (!choice) {
    throw new SettingsError(`No model chosen for "${MODEL_SLOTS[slot].label}" — pick one in Settings → Models.`)
  }
  return choice
}

export function setModelChoice(slot: ModelSlot, choice: ModelChoice): void {
  settingsRepo.setSetting(modelKey(slot), JSON.stringify(choice))
}

function readStoredKey(provider: Provider): StoredSecret | null {
  const raw = settingsRepo.getSetting(apiKeyKey(provider))
  return raw ? (JSON.parse(raw) as StoredSecret) : null
}

// Every paid call reads a key here, so this is the one place a signed-out app is
// stopped. Injected by main.ts: shared/ can't import the account feature.
let accountGate: () => void = () => {}
export function setAccountGate(gate: () => void): void {
  accountGate = gate
}

/** The provider's API key in plain text. Throws, naming where to fix it, when unusable. */
export function getApiKey(provider: Provider): string {
  accountGate()
  const stored = readStoredKey(provider)
  const label = PROVIDER_LABELS[provider]
  if (!stored) throw new SettingsError(`No ${label} API key — add it in Settings → Providers.`)
  try {
    return openSecret(stored)
  } catch {
    // Encrypted under a keyring this session can't open (another OS user, a
    // reset keyring). The key is unrecoverable — say so instead of sending junk.
    throw new SettingsError(`The saved ${label} API key can't be decrypted — re-enter it in Settings → Providers.`)
  }
}

export function setApiKey(provider: Provider, key: string): void {
  settingsRepo.setSetting(apiKeyKey(provider), JSON.stringify(sealSecret(key.trim())))
}

export function clearApiKey(provider: Provider): void {
  settingsRepo.deleteSetting(apiKeyKey(provider))
}

export interface KeyStatus {
  set: boolean
  encrypted: boolean
  /** Last 4 characters, so the user can tell keys apart. Null when unset or unreadable. */
  last4: string | null
  unreadable: boolean
}

/**
 * Everything the Settings page shows. Keys are reduced to status + last 4 —
 * the value itself never crosses to the renderer.
 */
export function settingsForUi() {
  const keys = {} as Record<Provider, KeyStatus>
  for (const provider of PROVIDERS) {
    const stored = readStoredKey(provider)
    let last4: string | null = null
    let unreadable = false
    if (stored) {
      try {
        last4 = openSecret(stored).slice(-4)
      } catch {
        unreadable = true
      }
    }
    keys[provider] = { set: Boolean(stored), encrypted: stored?.encrypted ?? false, last4, unreadable }
  }
  const models = Object.fromEntries(SLOT_IDS.map((slot) => [slot, readChoice(slot)])) as Record<ModelSlot, ModelChoice | null>
  return { keys, models, visionImageLayout: getVisionImageLayout() }
}

const PERFORMANCE_KEY = 'app.performance'

/**
 * Settings → Performance (./performance.ts). Unlike the rows above it is also held in memory, because the
 * ffmpeg runner reads it per process and must stay DB-free: main.ts applies the saved mode at startup, and
 * saving updates both.
 */
export function savedPerformanceMode(): PerformanceMode {
  const raw = settingsRepo.getSetting(PERFORMANCE_KEY)
  const parsed: unknown = raw ? JSON.parse(raw) : null
  return isPerformanceMode(parsed) ? parsed : DEFAULT_PERFORMANCE_MODE
}

export function savePerformanceMode(mode: PerformanceMode): void {
  settingsRepo.setSetting(PERFORMANCE_KEY, JSON.stringify(mode))
  setPerformanceMode(mode)
}

const VISION_LAYOUT_KEY = 'vision.imageLayout'

/** Plan 37 V1(c). Read when a vision stage starts, so a change applies to the next run with no restart. */
export function getVisionImageLayout(): VisionImageLayout {
  const raw = settingsRepo.getSetting(VISION_LAYOUT_KEY)
  return (VISION_IMAGE_LAYOUTS as readonly string[]).includes(raw ?? '') ? (raw as VisionImageLayout) : DEFAULT_VISION_IMAGE_LAYOUT
}

export function setVisionImageLayout(layout: VisionImageLayout): void {
  settingsRepo.setSetting(VISION_LAYOUT_KEY, layout)
}
