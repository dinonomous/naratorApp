// The OAuth 2.1 + PKCE client for the desktop login (RFC 8252: Authorization
// Code + PKCE with a loopback redirect). Electron-free — only node builtins
// and `fetch` — so tools/checks/pkce.check.ts and apps/web's Playwright suite
// can import it directly by relative path, same as the rest of tools/checks.
import { createServer, type Server } from 'node:http'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export interface TokenResponse {
  access_token: string
  refresh_token: string
  expires_in: number
  token_type?: string
  scope?: string
}

export type OAuthErrorCode =
  | 'network' // can't reach the server at all — the offline case
  | 'invalid_grant' // refresh/code rejected — signed out server-side
  | 'server' // any other non-2xx from the token/authorize/revoke endpoint
  | 'denied' // the user declined on the provider's consent/login page
  | 'timeout' // the 5-minute loopback window elapsed with no callback
  | 'cancelled' // the caller aborted via the AbortSignal

export class OAuthError extends Error {
  code: OAuthErrorCode
  constructor(code: OAuthErrorCode, message: string) {
    super(message)
    this.name = 'OAuthError'
    this.code = code
  }
}

function base64url(buf: Buffer): string {
  return buf.toString('base64url')
}

/** RFC 7636 S256: base64url(sha256(verifier)). Exported so pkce.check.ts can pin the RFC 7636 appendix B vector. */
export function s256(verifier: string): string {
  return base64url(createHash('sha256').update(verifier).digest())
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32))
  return { verifier, challenge: s256(verifier) }
}

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000

/** Form-POSTs the token/revoke endpoint and turns a non-2xx or network failure into a typed OAuthError. */
async function postForm(url: string, body: URLSearchParams): Promise<unknown> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(15_000),
    })
  } catch (err) {
    throw new OAuthError('network', `Can't reach ${url}: ${err instanceof Error ? err.message : String(err)}`)
  }
  const parsed = await res.json().catch(() => null)
  if (!res.ok) {
    const errorCode = parsed && typeof parsed === 'object' ? (parsed as { error?: string }).error : undefined
    const message =
      (parsed && typeof parsed === 'object' && (parsed as { error_description?: string }).error_description) ||
      errorCode ||
      `HTTP ${res.status}`
    throw new OAuthError(errorCode === 'invalid_grant' ? 'invalid_grant' : 'server', message)
  }
  return parsed
}

export interface LoopbackLoginOptions {
  apiUrl: string
  webUrl: string
  clientId: string
  /** Opens the URL in the system browser — injected so this module never touches electron. */
  open: (url: string) => void | Promise<void>
  signal?: AbortSignal
}

/**
 * Runs the RFC 8252 loopback flow end to end: spins up a one-shot
 * `127.0.0.1:0` server, opens the authorize URL, waits for `/callback`, then
 * exchanges the code. Resolves with the token response; rejects with an
 * `OAuthError` on timeout, cancellation, denial or a token-exchange failure.
 */
export async function startLoopbackLogin(opts: LoopbackLoginOptions): Promise<TokenResponse> {
  const { apiUrl, webUrl, clientId, open, signal } = opts
  if (signal?.aborted) throw new OAuthError('cancelled', 'Sign-in cancelled')

  const { verifier, challenge } = createPkce()
  const state = base64url(randomBytes(32))
  const stateBuf = Buffer.from(state)

  const { code, redirectUri } = await new Promise<{ code: string; redirectUri: string }>((resolve, reject) => {
    let redirectUri = ''
    let done = false
    let timer: ReturnType<typeof setTimeout>

    const finish = (fn: () => void) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      server.close()
      fn()
    }
    const onAbort = () => finish(() => reject(new OAuthError('cancelled', 'Sign-in cancelled')))

    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== '/callback') {
        res.writeHead(404).end()
        return
      }

      const gotState = Buffer.from(url.searchParams.get('state') ?? '')
      const stateOk = gotState.length === stateBuf.length && timingSafeEqual(gotState, stateBuf)
      if (!stateOk) {
        // Wrong/forged state: reject THIS request only, keep listening for the real callback.
        res.writeHead(400, { 'content-type': 'text/plain' }).end('State mismatch')
        return
      }

      const error = url.searchParams.get('error')
      const authCode = url.searchParams.get('code')
      res.writeHead(302, { location: `${webUrl}/desktop/signed-in` }).end()

      if (error) {
        finish(() => reject(new OAuthError(error === 'access_denied' ? 'denied' : 'server', error)))
      } else if (authCode) {
        finish(() => resolve({ code: authCode, redirectUri }))
      } else {
        finish(() => reject(new OAuthError('server', 'Callback carried neither code nor error')))
      }
    })

    timer = setTimeout(() => finish(() => reject(new OAuthError('timeout', 'Sign-in timed out'))), LOGIN_TIMEOUT_MS)
    signal?.addEventListener('abort', onAbort)
    server.on('error', (err) => finish(() => reject(new OAuthError('server', String(err)))))

    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port
      redirectUri = `http://127.0.0.1:${port}/callback`

      const authorizeUrl = new URL(`${apiUrl}/api/auth/oauth2/authorize`)
      authorizeUrl.searchParams.set('response_type', 'code')
      authorizeUrl.searchParams.set('client_id', clientId)
      authorizeUrl.searchParams.set('redirect_uri', redirectUri)
      authorizeUrl.searchParams.set('code_challenge', challenge)
      authorizeUrl.searchParams.set('code_challenge_method', 'S256')
      authorizeUrl.searchParams.set('state', state)
      authorizeUrl.searchParams.set('scope', 'openid offline_access')
      // RFC 8707 resource indicator — must match on /authorize AND /token to get a JWT access token.
      authorizeUrl.searchParams.set('resource', apiUrl)

      Promise.resolve(open(authorizeUrl.toString())).catch((err) =>
        finish(() => reject(new OAuthError('server', err instanceof Error ? err.message : String(err)))),
      )
    })
  })

  return exchangeCode({ apiUrl, clientId, code, verifier, redirectUri })
}

async function exchangeCode(params: {
  apiUrl: string
  clientId: string
  code: string
  verifier: string
  redirectUri: string
}): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    code_verifier: params.verifier,
    redirect_uri: params.redirectUri,
    client_id: params.clientId,
    resource: params.apiUrl,
  })
  return (await postForm(`${params.apiUrl}/api/auth/oauth2/token`, body)) as TokenResponse
}

export async function refreshTokens(opts: {
  apiUrl: string
  clientId: string
  refreshToken: string
}): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: opts.refreshToken,
    client_id: opts.clientId,
    resource: opts.apiUrl,
  })
  return (await postForm(`${opts.apiUrl}/api/auth/oauth2/token`, body)) as TokenResponse
}

/** Best-effort: logout must clear local state regardless of whether the server is reachable. */
export async function revokeToken(opts: { apiUrl: string; clientId: string; refreshToken: string }): Promise<void> {
  const body = new URLSearchParams({
    token: opts.refreshToken,
    token_type_hint: 'refresh_token',
    client_id: opts.clientId,
  })
  try {
    await fetch(`${opts.apiUrl}/api/auth/oauth2/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    })
  } catch {
    // offline logout still clears the local copy — see session.ts
  }
}
