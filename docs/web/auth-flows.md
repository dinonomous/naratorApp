# Authentication flows

How the browser signs in (email code + Turnstile, Google), how the desktop app's OAuth request resumes through this site, and how sign-out everywhere and account deletion work.

## Key files

| Path | Role |
|---|---|
| `apps/web/app/sign-in/page.tsx` | Sign-in UI; resumes an OAuth request by navigating to the `url` the API returns |
| `apps/web/app/consent/page.tsx` | OAuth consent (third-party clients only) |
| `apps/web/app/desktop/signed-in/page.tsx` | Final "return to Narrator" page |
| `apps/web/app/account/page.tsx` | Sign out everywhere, delete account, devices |
| `apps/web/services/auth-client.ts` | Client with `oauthProviderClient` + `emailOTPClient` |
| `apps/api/src/services/auth.ts` | Server: Better Auth config (Google, jwt, oauthProvider, emailOTP, captcha, admin) |
| `apps/api/src/routes/me.ts` | `/v1/me`, delete, sign-out-everywhere |
| `apps/desktop/main/features/account/oauth.ts` | Desktop side of the PKCE loopback flow |
| `apps/web/e2e/auth.spec.ts`, `apps/web/e2e/otp.ts` | Tests that drive these flows |

The API side (token lifetimes, rate limits, JWT claims) is documented with `apps/api`; this doc covers what the web app does and why.

## Captcha (Turnstile)

`/sign-in` and `/beta` mount a Turnstile widget (`NEXT_PUBLIC_TURNSTILE_SITE_KEY`). Its `onSuccess` stores a token in state; every sensitive call passes it as the header `x-captcha-response`; the API's captcha plugin verifies it for `/sign-in/social`, `/sign-in/email-otp` and `/email-otp/send-verification-otp`.

- Tokens are **single use**. After each call the page runs `resetCaptcha()` (drop the token, `turnstileRef.reset()`), so buttons stay disabled until a fresh token arrives. That is why buttons flash disabled between "Send code" and "Verify".
- The Google button is also gated on the token, because `/sign-in/social` is a captcha endpoint.
- Locally the site key is Cloudflare's always-pass test key; it still round-trips to `challenges.cloudflare.com`, so buttons take a moment to enable (tests wait for this, see [testing.md](testing.md)).

## Email code sign-in

```
 Browser (/sign-in)                         API (Better Auth)                 Email
 ------------------                         -----------------                 -----
 Turnstile -> token
 sendVerificationOtp({email, type:"sign-in"})
   + header x-captcha-response  ----------> verify captcha, rate-limit
                                            create 6-digit OTP (5 min, 3 tries)
                                            sendVerificationOTP() -----------> Resend
                                                                              (or console.log
                                                                               when no RESEND_API_KEY)
 <-- 200 --------------------------------
 setStep("otp"); resetCaptcha()
 (Turnstile issues a fresh token)
 signIn.emailOtp({email, otp}) + captcha --> verify OTP, create user if new,
                                            create session
 <-- Set-Cookie session (host-only on API)
     body may contain { url } -------------
 url ? location.assign(url)  :  router.push("/account")
```

- New users are created implicitly on first successful code.
- OTP length is 6, expiry 5 minutes, 3 attempts (`apps/api/src/services/auth.ts`).
- The email plugin rate limit is 3 sends and 3 verifies per 60 s per IP. The UI does not surface a rate-limit message specially; Better Auth's `error.message` is shown ("Couldn't send the code." / "That code didn't work." as fallbacks). `/beta` adds a 30 s client-side resend countdown.

## Google

`authClient.signIn.social({ provider: "google", callbackURL: `${origin}/account` })` with the captcha header. On success the browser is sent to Google, then back through the API's `/api/auth/callback/google`, then to `/account`. Only on an error does the page reset the captcha and show a message.

Note the fixed `callbackURL`: the Google path always lands on `/account`. The email path handles a pending OAuth request (below); whether a Google sign-in mid-authorize resumes the request depends on the `oauth_query` the client attaches, and the e2e suite only covers the email path.

## Desktop OAuth resume

The desktop app opens the system browser at the API's authorize URL. The API has no session for the browser, so it redirects to this site's `/sign-in`, carrying a signed query. After sign-in the API resumes the authorize request and redirects to the desktop's loopback server.

```
 Desktop app            System browser                API (narrator-api)        Web (/sign-in)
 -----------            --------------                ------------------        --------------
 start 127.0.0.1:<p>
 open ------------------> GET /api/auth/oauth2/authorize
   ?client_id=narator-desktop&redirect_uri=http://127.0.0.1:<p>/callback
   &code_challenge=...(S256)&state=...&scope=openid offline_access&resource=<API_ORIGIN>
                                                       no session
                                                       302 -> WEB/sign-in?<signed oauth query> ---->
                                                                                  user enters email,
                                                                                  code (Turnstile)
                                          POST /api/auth/sign-in/email-otp
                                          (oauthProviderClient adds oauth_query)
                                                       session cookie set;
                                                       response { url: <authorize resume> }
                                          <---------- 
                        window.location.assign(url) -> GET /oauth2/authorize (now with cookie)
                                                       skip_consent for narator-desktop
                                                       302 -> http://127.0.0.1:<p>/callback?code&state
 loopback server <----- (browser follows)
 checks state,
 302 -> WEB/desktop/signed-in  ------------------------------------------------------>  "You're signed in.
 exchanges code at /token (PKCE + resource) -> JWT access + refresh tokens               Return to Narrator."
```

Web-side responsibilities, and the reasons behind them:

1. `/sign-in` must `window.location.assign` the `url` returned by the auth call. `apps/api/README.md` lists this as a fact the other apps depend on. `router.push` would not work: `url` points at the API origin, and the resume must be a real navigation so the browser sends the API cookie and follows the redirect chain to a `http://127.0.0.1` address.
2. `resumeUrl(data)` in `sign-in/page.tsx` treats any `url` in the response as a resume. With no `url` (a plain sign-in), it goes to `/account`.
3. The page adds no query-string handling of its own; the signed `oauth_query` is read from `window.location` by `oauthProviderClient` and attached to auth requests. This is why the same `authClient` instance must be used for sign-in.
4. `/consent` is only reached for clients without `skip_consent`. `narator-desktop` has it, so it is not part of the desktop flow.
5. `/desktop/signed-in` is purely cosmetic: the tokens never pass through the browser. The desktop's loopback handler redirects the tab there so the user sees a friendly end state instead of a blank response.
6. Loopback redirect matching ignores the port (RFC 8252), so the desktop can bind any free port.

The e2e test "desktop OAuth resume through the loopback" uses the real desktop `startLoopbackLogin` and points its `open` at Playwright's page.

## Sign out everywhere

`/account` -> "Sign out everywhere" -> `POST /v1/me/sign-out-everywhere` (cookie auth, Origin checked). The API deletes the user's `session`, `oauthRefreshToken` and `oauthAccessToken` rows and writes a `logout` audit row. That signs out every browser and every desktop install (a desktop's access JWT stays valid until its 15 minute expiry, but it can no longer refresh). The page then `router.replace("/sign-in")` without checking the response status.

There is no plain "sign out" button on `/account`. The only `authClient.signOut()` call is the "Not you? Sign out" link on the beta form's email step.

## Account deletion

`/account` -> "Delete account" -> `window.confirm("Delete your account? This can't be undone.")` -> `DELETE /v1/me`. The API deletes the `user` row; foreign keys cascade to devices, audit log, events (and, per the privacy page, the beta application). The page redirects to `/sign-in`. The e2e test then visits `/account` and expects to be bounced to `/sign-in`, proving the session is gone.

## Gotchas

- The session cookie is host-only on the API host, `httpOnly`, `SameSite=Lax`. The web app cannot inspect it; "am I signed in" always means `GET /v1/me`.
- A code that fails verification consumes an attempt (3 per OTP); the client must not auto-retry.
- Turnstile expiry (`onExpire`) nulls the token and disables the buttons until the widget refreshes itself.
- If you add a new auth call, send `captchaHeaders()` if its endpoint is in the API's captcha `endpoints` list, and call `resetCaptcha()` afterwards.
- Do not replace `window.location.assign(url)` with a router navigation.
