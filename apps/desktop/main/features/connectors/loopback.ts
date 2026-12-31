import { createServer } from 'node:http'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { ConnectorError, type OAuthGrant, type OAuthLoopbackAuth } from './types'

function s256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

const AUTH_TIMEOUT_MS = 5 * 60 * 1000

export interface LoopbackAuthOptions {
  auth: OAuthLoopbackAuth
  clientId: string
  clientSecret?: string
  /** Opens the authorize URL in the system browser (injected so this file stays electron-free). */
  open: (url: string) => void | Promise<void>
  /** Called with the authorize URL as soon as the loopback listener is ready (for copy-link UI). */
  onAuthUrl?: (url: string) => void
  /** Where the browser is sent after the callback (the web "done" page, same as account login). */
  redirectUrl?: string
  fetch?: typeof fetch
  signal?: AbortSignal
  /** How long the loopback listener waits for the callback; defaults to 5 minutes. */
  timeoutMs?: number
}

/**
 * RFC 8252 / Google desktop OAuth: PKCE + one-shot 127.0.0.1 listener, then
 * code → tokens. Same shape as features/account/oauth.ts, parameterized by the
 * connector's spec so every OAuth platform reuses it.
 */
export async function runLoopbackAuth(opts: LoopbackAuthOptions): Promise<OAuthGrant> {
  const { auth, clientId, clientSecret, open, signal } = opts
  const fetchImpl = opts.fetch ?? fetch
  if (signal?.aborted) throw new ConnectorError('reauth', 'Authorization cancelled')

  const verifier = randomBytes(32).toString('base64url')
  const challenge = s256(verifier)
  const state = randomBytes(32).toString('base64url')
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
    const onAbort = () => finish(() => reject(new ConnectorError('reauth', 'Authorization cancelled')))

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== '/callback') {
        res.writeHead(404).end()
        return
      }
      const got = Buffer.from(url.searchParams.get('state') ?? '')
      if (got.length !== stateBuf.length || !timingSafeEqual(got, stateBuf)) {
        res.writeHead(400, { 'content-type': 'text/plain' }).end('State mismatch')
        return
      }
      const error = url.searchParams.get('error')
      const authCode = url.searchParams.get('code')
      if (opts.redirectUrl) {
        res.writeHead(302, { location: opts.redirectUrl }).end()
      } else {
        res
          .writeHead(error ? 400 : 200, { 'content-type': 'text/html' })
          .end(
            error ? `Authorization failed: ${error}. You can close this tab.` : 'Connected. You can close this tab and return to Narrator.',
          )
      }
      if (error) finish(() => reject(new ConnectorError('reauth', `Authorization was refused (${error}).`)))
      else if (authCode) finish(() => resolve({ code: authCode, redirectUri }))
      else finish(() => reject(new ConnectorError('reauth', 'Callback carried neither code nor error.')))
    })

    timer = setTimeout(
      () => finish(() => reject(new ConnectorError('reauth', 'Authorization timed out — the sign-in link expired.'))),
      opts.timeoutMs ?? AUTH_TIMEOUT_MS,
    )
    signal?.addEventListener('abort', onAbort)
    server.on('error', (err) => finish(() => reject(new ConnectorError('network', String(err)))))

    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port
      redirectUri = `http://127.0.0.1:${port}/callback`
      const url = new URL(auth.authorizeUrl)
      url.searchParams.set('response_type', 'code')
      url.searchParams.set('client_id', clientId)
      url.searchParams.set('redirect_uri', redirectUri)
      url.searchParams.set('scope', auth.scope)
      url.searchParams.set('state', state)
      url.searchParams.set('code_challenge', challenge)
      url.searchParams.set('code_challenge_method', 'S256')
      for (const [key, value] of Object.entries(auth.extraAuthorizeParams ?? {})) url.searchParams.set(key, value)
      opts.onAuthUrl?.(url.toString())
      Promise.resolve(open(url.toString())).catch((err) =>
        finish(() => reject(new ConnectorError('network', err instanceof Error ? err.message : String(err)))),
      )
    })
  })

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret } : {}),
  })
  let res: Response
  try {
    res = await fetchImpl(auth.tokenUrl, {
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
    throw new ConnectorError('reauth', json?.error_description || json?.error || `Token exchange failed (HTTP ${res.status})`)
  }
  if (!json.refresh_token) {
    throw new ConnectorError(
      'reauth',
      'Google did not return a refresh token. Remove Narrator at myaccount.google.com/permissions, then try connecting again.',
    )
  }
  return {
    credential: { kind: 'oauth', refreshToken: json.refresh_token },
    accessToken: json.access_token,
    expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
  }
}
