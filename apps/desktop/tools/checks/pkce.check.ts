import assert from 'assert'
import { createServer } from 'http'
import { s256, startLoopbackLogin } from '../../main/features/account/oauth'

// RFC 7636 Appendix B.1 test vector.
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
const EXPECTED_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
assert.equal(s256(VERIFIER), EXPECTED_CHALLENGE, 'RFC 7636 Appendix B.1 vector')

/**
 * `startLoopbackLogin` end to end, with no network and no electron: a stub
 * `open` plays the browser (node fetch straight at the loopback callback,
 * first with a wrong `state`, then the right one) and `apiUrl` points at a
 * throwaway http server standing in for the token endpoint.
 */
async function testLoopback() {
  const fakeApi = createServer((req, res) => {
    if (req.url?.startsWith('/api/auth/oauth2/token')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ access_token: 'fake.jwt.token', refresh_token: 'fake-refresh', expires_in: 900 }))
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => fakeApi.listen(0, '127.0.0.1', resolve))
  const apiUrl = `http://127.0.0.1:${(fakeApi.address() as { port: number }).port}`

  let wrongStateStatus = 0

  const open = async (url: string) => {
    const authorizeUrl = new URL(url)
    const redirectUri = authorizeUrl.searchParams.get('redirect_uri')!
    const state = authorizeUrl.searchParams.get('state')!

    // A forged/stray callback: must be rejected without resolving the login.
    const badUrl = new URL(redirectUri)
    badUrl.searchParams.set('code', 'nope')
    badUrl.searchParams.set('state', 'wrong-state-value-wrong-state-value')
    const badRes = await fetch(badUrl, { redirect: 'manual' })
    wrongStateStatus = badRes.status

    // The real callback, with the right state.
    const goodUrl = new URL(redirectUri)
    goodUrl.searchParams.set('code', 'auth-code-123')
    goodUrl.searchParams.set('state', state)
    await fetch(goodUrl, { redirect: 'manual' })
  }

  const tokens = await startLoopbackLogin({ apiUrl, webUrl: 'http://127.0.0.1:1', clientId: 'test-client', open })

  assert.equal(wrongStateStatus, 400, 'a state mismatch is rejected with 400')
  assert.equal(tokens.access_token, 'fake.jwt.token', 'the matching state resolves the login and exchanges the code')

  fakeApi.close()
}

testLoopback()
  .then(() => console.log('pkce.check.ts: all assertions passed'))
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
