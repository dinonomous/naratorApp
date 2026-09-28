import { safeStorage } from 'electron'

/**
 * API keys at rest. The only file in shared/settings that touches electron,
 * so the rest stays importable from tools/checks/.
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
  return canEncrypt()
    ? { value: safeStorage.encryptString(plain).toString('base64'), encrypted: true }
    : { value: plain, encrypted: false }
}

export function openSecret(stored: StoredSecret): string {
  return stored.encrypted ? safeStorage.decryptString(Buffer.from(stored.value, 'base64')) : stored.value
}
