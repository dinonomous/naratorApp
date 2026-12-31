import { ConnectorError, type ConnectorCredential, type OAuthLoopbackAuth } from './types'

export interface TokenManagerDeps {
  load(connectionId: number): ConnectorCredential | undefined
  save(connectionId: number, credential: ConnectorCredential): void
  appCredentials(connectorId: string): Record<string, string> | null
  fetch: typeof fetch
  now(): number
}

const EXPIRY_MARGIN_MS = 2 * 60 * 1000

/**
 * Access tokens with single-flight refresh per connection. Access tokens live
 * in this in-memory map only — only the refresh token is persisted (sealed,
 * same path as BYOK provider keys). A 401 reaches the service as
 * `unauthorized`; it calls `accessToken(..., force=true)` once and retries the
 * capability, so one dead token never breaks a connected account until the
 * refresh token itself is rejected (`invalid_grant` → reauth).
 */
export class TokenManager {
  private inflight = new Map<number, Promise<string>>()
  private cache = new Map<number, { token: string; expiresAt: number }>()

  constructor(private deps: TokenManagerDeps) {}

  /** Seed the cache with the access token just issued by the OAuth code exchange. */
  seed(connectionId: number, token: string, expiresAt: number): void {
    this.cache.set(connectionId, { token, expiresAt })
  }

  /** Disconnect / credential change: drop the cached access token and any pending refresh. */
  forget(connectionId: number): void {
    this.cache.delete(connectionId)
    this.inflight.delete(connectionId)
  }

  async accessToken(connectionId: number, connectorId: string, auth: OAuthLoopbackAuth, force = false): Promise<string> {
    if (!force) {
      const cred = this.deps.load(connectionId)
      if (!cred) throw new ConnectorError('reauth', 'No credential stored for this connection — reconnect it.')
      if (cred.kind === 'token') return cred.token
      const cached = this.cache.get(connectionId)
      if (cached && cached.expiresAt - this.deps.now() > EXPIRY_MARGIN_MS) return cached.token
    }
    return this.refresh(connectionId, connectorId, auth)
  }

  private refresh(connectionId: number, connectorId: string, auth: OAuthLoopbackAuth): Promise<string> {
    const pending = this.inflight.get(connectionId)
    if (pending) return pending

    const run = (async () => {
      const cred = this.deps.load(connectionId)
      if (!cred || cred.kind !== 'oauth' || !cred.refreshToken) {
        throw new ConnectorError('reauth', 'The stored credential has no refresh token — reconnect this account.')
      }
      const app = this.deps.appCredentials(connectorId) ?? {}
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: cred.refreshToken,
        client_id: app.clientId ?? '',
        ...(app.clientSecret ? { client_secret: app.clientSecret } : {}),
      })
      let res: Response
      try {
        res = await this.deps.fetch(auth.tokenUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body,
        })
      } catch (err) {
        throw new ConnectorError('network', `Can't reach the token endpoint: ${err instanceof Error ? err.message : String(err)}`)
      }
      const json = (await res.json().catch(() => null)) as {
        access_token?: string
        refresh_token?: string
        expires_in?: number
        error?: string
        error_description?: string
      } | null
      if (!res.ok || !json?.access_token) {
        const message = json?.error_description || json?.error || `Token refresh failed (HTTP ${res.status})`
        // invalid_grant covers revocation, 6-month expiry, Testing-mode 7 days, password change.
        const kind = res.status >= 500 ? 'network' : 'reauth'
        throw new ConnectorError(kind, kind === 'reauth' ? `Reconnect this account: ${message}` : message)
      }
      const expiresAt = this.deps.now() + (json.expires_in ?? 3600) * 1000
      this.cache.set(connectionId, { token: json.access_token, expiresAt })
      // Google may rotate the refresh token; persist only that, never the access token.
      if (json.refresh_token && json.refresh_token !== cred.refreshToken) {
        this.deps.save(connectionId, { kind: 'oauth', refreshToken: json.refresh_token })
      }
      return json.access_token
    })()

    this.inflight.set(connectionId, run)
    run
      .finally(() => {
        if (this.inflight.get(connectionId) === run) this.inflight.delete(connectionId)
      })
      .catch(() => {})
    return run
  }

  /** Best-effort revocation at disconnect; local rows are deleted regardless. */
  async revoke(connectorId: string, auth: OAuthLoopbackAuth, credential: ConnectorCredential): Promise<void> {
    if (!auth.revokeUrl || credential.kind !== 'oauth') return
    const app = this.deps.appCredentials(connectorId) ?? {}
    const body = new URLSearchParams({ token: credential.refreshToken, ...(app.clientId ? { client_id: app.clientId } : {}) })
    await this.deps
      .fetch(auth.revokeUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body })
      .catch(() => {})
  }
}
