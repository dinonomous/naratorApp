import { safeStorage } from 'electron'
import * as settingsRepo from '../db/repository/appSettings'

/**
 * Secrets at rest: API keys, account/connection tokens, MCP token. The only
 * file in shared/settings that touches electron, so the rest stays importable
 * from tools/checks/.
 *
 * safeStorage encrypts with the OS keychain (Keychain, DPAPI, libsecret /
 * kwallet). On Linux with no keyring it falls back to `basic_text` — a
 * hardcoded password, i.e. obfuscation — while still reporting itself
 * "available", so that backend counts as NOT encrypted here. The key is then
 * stored as plaintext and Settings says so: the same exposure a plaintext .env
 * had, made visible rather than dressed up.
 */

export interface StoredSecret {
  value: string
  encrypted: boolean
}

function canEncrypt(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false
  return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'
}

export function sealSecret(plain: string): StoredSecret {
  return canEncrypt() ? { value: safeStorage.encryptString(plain).toString('base64'), encrypted: true } : { value: plain, encrypted: false }
}

export function openSecret(stored: StoredSecret): string {
  return stored.encrypted ? safeStorage.decryptString(Buffer.from(stored.value, 'base64')) : stored.value
}

// --- One sealed-secret path in app_settings (BYOK keys and connector creds alike) -----------------------

export function readStoredSecret(key: string): StoredSecret | null {
  const raw = settingsRepo.getSetting(key)
  return raw ? (JSON.parse(raw) as StoredSecret) : null
}

/** Seals the plain value and writes it under `key` in app_settings, same JSON wrapper as every secret. */
export function writeStoredSecret(key: string, plain: string): void {
  settingsRepo.setSetting(key, JSON.stringify(sealSecret(plain)))
}

export function removeStoredSecret(key: string): void {
  settingsRepo.deleteSetting(key)
}

export interface SecretStatus {
  set: boolean
  encrypted: boolean
  /** Last 4 characters, so the user can tell secrets apart. Null when unset or unreadable. */
  last4: string | null
  unreadable: boolean
}

/** What Settings shows: status + last 4 — the secret itself never crosses to the renderer. */
export function storedSecretStatus(key: string): SecretStatus {
  const stored = readStoredSecret(key)
  let last4: string | null = null
  let unreadable = false
  if (stored) {
    try {
      last4 = openSecret(stored).slice(-4)
    } catch {
      unreadable = true
    }
  }
  return { set: Boolean(stored), encrypted: stored?.encrypted ?? false, last4, unreadable }
}
