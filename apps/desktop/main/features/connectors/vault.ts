import { openSecret, readStoredSecret, removeStoredSecret, writeStoredSecret } from '~/shared/settings/secrets'
import type { AppCredentialField, ConnectorCredential, OAuthCredential } from './types'

/**
 * Connector secrets use the same sealed app_settings path as BYOK provider
 * keys (shared/settings/secrets.ts): app credentials under `connectorApp.<id>`,
 * an account's refresh token under `connectorCredential.<connectionId>`.
 * Access tokens never touch disk (see tokens.ts). Nothing here ever travels to
 * the renderer.
 */

const appKey = (connectorId: string) => `connectorApp.${connectorId}`
const credentialKey = (connectionId: number) => `connectorCredential.${connectionId}`

export function getAppCredentials(connectorId: string): Record<string, string> | null {
  const stored = readStoredSecret(appKey(connectorId))
  if (!stored) return null
  try {
    const parsed = JSON.parse(openSecret(stored)) as Record<string, string>
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

export function setAppCredentials(connectorId: string, values: Record<string, string>): void {
  writeStoredSecret(appKey(connectorId), JSON.stringify(values))
}

export function clearAppCredentials(connectorId: string): void {
  removeStoredSecret(appKey(connectorId))
}

export interface CredentialFieldStatus {
  key: string
  set: boolean
  encrypted: boolean
  last4?: string
  unreadable?: boolean
}

export function appCredentialStatus(connectorId: string, fields: AppCredentialField[]): CredentialFieldStatus[] {
  const stored = readStoredSecret(appKey(connectorId))
  if (!stored) return fields.map((f) => ({ key: f.key, set: false, encrypted: false }))
  try {
    const values = JSON.parse(openSecret(stored)) as Record<string, string>
    return fields.map((f) => {
      const value = values[f.key]
      return value
        ? { key: f.key, set: true, encrypted: stored.encrypted, last4: value.slice(-4) }
        : { key: f.key, set: false, encrypted: stored.encrypted }
    })
  } catch {
    return fields.map((f) => ({ key: f.key, set: false, encrypted: false, unreadable: true }))
  }
}

export function loadCredential(connectionId: number): ConnectorCredential | undefined {
  const stored = readStoredSecret(credentialKey(connectionId))
  if (!stored) return undefined
  try {
    const parsed = JSON.parse(openSecret(stored)) as ConnectorCredential
    if (parsed.kind !== 'oauth') return parsed
    // Older rows stored the short-lived access token too; scrub it at rest now that it is memory-only.
    const clean: OAuthCredential = { kind: 'oauth', refreshToken: parsed.refreshToken }
    if ('accessToken' in parsed || 'expiresAt' in parsed) writeStoredSecret(credentialKey(connectionId), JSON.stringify(clean))
    return clean
  } catch {
    return undefined
  }
}

export function saveCredential(connectionId: number, credential: ConnectorCredential): void {
  const clean: ConnectorCredential = credential.kind === 'oauth' ? { kind: 'oauth', refreshToken: credential.refreshToken } : credential
  writeStoredSecret(credentialKey(connectionId), JSON.stringify(clean))
}

export function deleteCredential(connectionId: number): void {
  removeStoredSecret(credentialKey(connectionId))
}
