import type { z } from 'zod'

/**
 * Connector contracts (plan 38). Import-free and alias-free so the renderer
 * value-imports them, tools/checks runs them bare, and the service/adapter
 * split stays honest. Platform-specific choices live in a platform's spec.
 */

export type ConnectorErrorKind =
  | 'reauth' // credential is dead or missing a scope — user must reconnect
  | 'unauthorized' // internal: 401 on a call; the service refreshes once, then marks reauth
  | 'quota' // the platform's own daily/project quota is used up
  | 'rate' // too many requests — safe to retry later
  | 'rejected' // platform refused the content (validation, policy, duplicate)
  | 'bad_request' // our input failed validation before any network call
  | 'network' // unreachable / timeout / transient server error
  | 'unsupported' // connector does not declare this capability

export class ConnectorError extends Error {
  kind: ConnectorErrorKind
  constructor(kind: ConnectorErrorKind, message: string) {
    super(message)
    this.name = 'ConnectorError'
    this.kind = kind
  }
}

export interface OAuthLoopbackAuth {
  kind: 'oauth-loopback'
  authorizeUrl: string
  tokenUrl: string
  revokeUrl?: string
  scope: string
  extraAuthorizeParams?: Record<string, string>
}

export interface ManualTokenAuth {
  kind: 'manual-token'
  /** Where the user pastes/mints the token, shown in the wizard. */
  hint: string
}

export type ConnectorAuth = OAuthLoopbackAuth | ManualTokenAuth

export interface AppCredentialField {
  key: string
  label: string
  hint?: string
  secret?: boolean
  required: boolean
  /** Optional regex (source string) the trimmed value must match; shared by the FE form and the BE router. */
  pattern?: string
  patternMessage?: string
}

/** What is wrong with one credential field's value, or null when it is fine (or an empty optional field). */
export function credentialFieldProblem(field: AppCredentialField, value: string | undefined): string | null {
  const v = (value ?? '').trim()
  if (!v) return field.required ? `${field.label} is required.` : null
  if (field.pattern && !new RegExp(field.pattern).test(v)) return field.patternMessage ?? `${field.label} doesn't look valid.`
  return null
}

export interface CapabilitySpec {
  /** `read` capabilities are not recorded in the publications ledger. */
  kind: 'read' | 'write'
  /** Cannot be undone (deletes content remotely) — MCP exposes it as a destructive tool. */
  destructive?: boolean
  description: string
  input: z.ZodType
  output: z.ZodType
}

export interface ConnectorSpec {
  id: string
  label: string
  description: string
  /** Human steps shown in the setup wizard, in order. */
  setupSteps: string[]
  docsUrl: string
  appCredentialFields: AppCredentialField[]
  auth: ConnectorAuth
  capabilities: Record<string, CapabilitySpec>
}

/** What is persisted for an OAuth connection: only the refresh token (sealed like a BYOK key). */
export interface OAuthCredential {
  kind: 'oauth'
  refreshToken: string
}

/** The short-lived access token from the token endpoint — kept in memory only, never stored. */
export interface OAuthGrant {
  credential: OAuthCredential
  accessToken: string
  expiresAt: number
}

export interface ManualCredential {
  kind: 'token'
  token: string
}

export type ConnectorCredential = OAuthCredential | ManualCredential

export interface AdapterRequest {
  capability: string
  input: unknown
  accessToken: string
  appCredentials: Record<string, string>
  fetch: typeof fetch
  onProgress?: (percent: number) => void
  signal?: AbortSignal
}

export interface ConnectorAdapter {
  invoke(req: AdapterRequest): Promise<unknown>
}

export const CONNECTION_STATUSES = ['active', 'needs_reauth', 'disabled'] as const
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number]
