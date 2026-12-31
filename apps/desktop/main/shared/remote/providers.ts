import type { Provider } from '../settings/slots'

/**
 * The online vendors the app calls over plain HTTP, as data: where they live, how they take a key, how long
 * an answer may take. Each is also a Settings provider (slots.ts `PROVIDERS`), which is where its key lives;
 * a vendor gets an entry here when something first calls it over HTTP (Gemini is only reached through LangChain).
 *
 * Import-free so tools/checks runs it; base URLs read the same env names core/config.ts does, so a dev
 * override still reaches every caller.
 */
export interface RemoteProvider {
  /** Request paths are appended to this. */
  baseUrl: () => string
  auth: (key: string) => Record<string, string>
  /** One request's limit. Sarvam measured hanging indefinitely (ch35, three requests), hence its own. */
  timeoutMs: () => number
}

const env = (name: string, fallback: string) => process.env[name]?.trim() || fallback
const envMs = (name: string, fallback: number) => Number(process.env[name]) || fallback

export const REMOTE_PROVIDERS = {
  openrouter: {
    baseUrl: () => env('OPENROUTER_BASE_URL', 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
    auth: (key) => ({ Authorization: `Bearer ${key}` }),
    timeoutMs: () => 180_000,
  },
  // The REST origin, not the chat base (`/v1`): text-to-speech lives at `/text-to-speech`.
  sarvam: {
    baseUrl: () => 'https://api.sarvam.ai',
    auth: (key) => ({ 'api-subscription-key': key }),
    timeoutMs: () => envMs('SARVAM_TIMEOUT_MS', 300_000),
  },
  elevenlabs: {
    baseUrl: () => 'https://api.elevenlabs.io',
    auth: (key) => ({ 'xi-api-key': key }),
    timeoutMs: () => 120_000,
  },
  // OpenCode Go's REST base (allowance meters); chat uses OPENCODE_BASE_URL through LangChain.
  opencode: {
    baseUrl: () => env('OPENCODE_USAGE_BASE_URL', 'https://opencode.ai/inference/go/v1').replace(/\/$/, ''),
    auth: (key) => ({ Authorization: `Bearer ${key}` }),
    timeoutMs: () => 15_000,
  },
} satisfies Partial<Record<Provider, RemoteProvider>>

export type RemoteProviderId = keyof typeof REMOTE_PROVIDERS
