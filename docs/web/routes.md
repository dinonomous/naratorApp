# Routes of `apps/web`

Every route under `apps/web/app/`: purpose, who can see it, data it loads, API calls, rendered states and key components.

## Key files

| Path | Role |
|---|---|
| `apps/web/app/page.tsx` | `/` |
| `apps/web/app/sign-in/page.tsx` | `/sign-in` |
| `apps/web/app/account/page.tsx` | `/account` |
| `apps/web/app/consent/page.tsx` | `/consent` |
| `apps/web/app/desktop/signed-in/page.tsx` | `/desktop/signed-in` |
| `apps/web/app/beta/page.tsx`, `apps/web/components/beta/BetaForm.tsx` | `/beta` |
| `apps/web/app/admin/beta/page.tsx`, `apps/web/components/admin/AdminBeta.tsx` | `/admin/beta` |
| `apps/web/app/privacy/page.tsx` | `/privacy` |

There are exactly eight routes. No `route.ts` handlers, no `middleware`, no `not-found.tsx`/`error.tsx`, no `robots`/`sitemap` files. Access control is never enforced by this app: the client asks the API, and the API answers 401/403.

## Summary

| Route | Rendering | Audience | API calls |
|---|---|---|---|
| `/` | server, static | anyone | none |
| `/sign-in` | client | anyone (also the API's `loginPage` for OAuth) | `authClient.emailOtp.sendVerificationOtp`, `authClient.signIn.emailOtp`, `authClient.signIn.social` |
| `/account` | client | signed-in users (redirects otherwise) | `GET /v1/me`, `GET /v1/devices`, `DELETE /v1/devices/:id`, `POST /v1/me/sign-out-everywhere`, `DELETE /v1/me` |
| `/consent` | client | reached only via API redirect for third-party OAuth clients | `authClient.oauth2.consent` |
| `/desktop/signed-in` | server, static | the browser tab the desktop app opens | none |
| `/beta` | client form under a server page | anyone; verifies email inside the form | `GET /v1/me`, OTP calls, `POST /v1/beta/applications`, `authClient.signOut` |
| `/admin/beta` | client | admin role only (enforced by API) | `GET /v1/admin/beta`, `POST /v1/admin/beta/:userId/invite` |
| `/privacy` | server, static | anyone | none |

## `/` Homepage

- **Purpose:** marketing page for the closed beta. See [homepage.md](homepage.md).
- **Data:** none at request time; all copy and media are in `apps/web/components/home/data.ts` and `apps/web/public/home/`.
- **States:** one. `metadata` sets title, description and Open Graph title/description.
- **Links out:** `/beta` (several CTAs), `/sign-in`, `/account`, `/privacy`, in-page anchors `#how #narrators #compare #pricing #faq #top #join`.

## `/sign-in`

- **Purpose:** sign in with Google or an emailed 6-digit code. Also the page the API's oauth-provider sends the browser to (`loginPage`) when the desktop app starts an authorize request.
- **Data:** none loaded. Local state: `step` (`email` | `otp`), `email`, `otp`, `captchaToken`, `error`, `busy`.
- **API calls:** `authClient.emailOtp.sendVerificationOtp({ email, type: "sign-in" })`, `authClient.signIn.emailOtp({ email, otp })`, `authClient.signIn.social({ provider: "google", callbackURL: <origin>/account })`. Each is sent with header `x-captcha-response`.
- **States:**
  - email step: Google button, "or" divider, email input + "Send code";
  - otp step: prompt "Enter the 6-digit code we sent to <email>", code input + "Verify";
  - inline `role="alert"` error under the form;
  - all buttons disabled while `busy` or until Turnstile yields a token.
- **After success:** if the response carries a `url` (an OAuth resume), `window.location.assign(url)`; otherwise `router.push("/account")`.
- **Key components:** `Turnstile` from `@marsidev/react-turnstile` (`size: "flexible"`, ref used to `reset()`), `Button`, `Input`.
- **Not present:** there is no "already signed in" redirect; a signed-in visitor sees the form again. No "change email"/resend link on the code step (the beta form has both).

## `/account`

- **Purpose:** see the account, remove registered desktop devices, sign out everywhere, delete the account.
- **Visibility:** signed-in users. `GET /v1/me` returning 401 does `router.replace("/sign-in")`.
- **Data:** on mount, `GET /v1/me` (`{ email, plan, ... }`) and `GET /v1/devices` (`{ devices: [{ id, name, platform, lastSeen }] }`), both `credentials: "include"`, fired in parallel.
- **States:**
  - before `me` resolves (or if it never does): renders `null`;
  - loaded: email, "<plan> plan", devices list ("No devices yet." when empty), error line, two buttons;
  - error line: `429` on device removal shows "You can remove another device after <date>." (from `retryAfter`); any other failure shows "Couldn't remove that device.".
- **Actions:**
  - Remove: `DELETE /v1/devices/:id`; on success filters it out of local state.
  - Sign out everywhere: `POST /v1/me/sign-out-everywhere`, then `router.replace("/sign-in")`.
  - Delete account: `window.confirm`, then `DELETE /v1/me`, then `/sign-in`.
- **Key components:** `Button` (outline, destructive, sm variants).
- **Gotchas:** see [auth-flows.md](auth-flows.md). Sign-out and delete ignore the response status and always redirect; the device fetch has no error handling, so a non-JSON or 401 response leaves `devices` null (no list, no message). `lastSeen` is typed but never displayed.

## `/consent`

- **Purpose:** OAuth consent screen for a future third-party client. The desktop client `narator-desktop` has `skip_consent`, so real users never land here; the page exists because the API's `oauthProvider` config requires a `consentPage` and it should not be a dead link.
- **Data:** none. The pending request rides in the `oauth_query` that `oauthProviderClient` attaches automatically.
- **API call:** `authClient.oauth2.consent({ accept })`, which maps to the plugin's `POST /oauth2/consent`. If the response has a `url`, navigate there with `window.location.assign`.
- **States:** heading "An app wants access to your account", Deny and Approve buttons, error line, both disabled while busy. It does not name the requesting app or its scopes.

## `/desktop/signed-in`

- **Purpose:** the landing page after the desktop app's loopback server receives the OAuth code. The desktop's `apps/desktop/main/features/account/oauth.ts` answers its `/callback` with a 302 to `<webUrl>/desktop/signed-in`.
- **Visibility:** anyone; it does no check and shows no user data.
- **Content:** "You're signed in." and "Return to Narrator." Static server component.

## `/beta`

- **Purpose:** the ten-question closed-beta application. Details in [beta-and-admin.md](beta-and-admin.md).
- **Data:** on mount, `GET /v1/me` to detect an existing session (skips the email and code steps).
- **API calls:** `authClient.emailOtp.sendVerificationOtp`, `authClient.signIn.emailOtp`, `authClient.signOut`, `POST /v1/beta/applications`.
- **States:** welcome (step 0), name (1), email (2), code (3), seven choice questions (4-10), notes (11), done (12); validation errors; submit error with Retry; 401 on submit bounces to step 2.
- **Key components:** `BetaForm` (single file, about 900 lines), `Turnstile` (steps 2 and 3, signed-out only), CSS module `apps/web/app/beta/beta.module.css`.
- **Metadata:** title "Join the Narrator beta".

## `/admin/beta`

- **Purpose:** list beta applications and invite applicants.
- **Visibility:** the page itself is public; the data is admin-only because `GET /v1/admin/beta` answers 401/403 otherwise. `metadata.robots` is `noindex, nofollow`. Nothing links to it.
- **States (`LoadState`):** `loading` (renders `null`), `unauthenticated` (401: link to `/sign-in`), `forbidden` (403: "Admins only."), `error` (any other non-OK), `ready` (table, or "No applications yet.").
- **Actions:** Invite button per non-invited row: `POST /v1/admin/beta/:userId/invite`; on success the row's status flips to Invited locally. A failed invite does nothing visible.

## `/privacy`

- **Purpose:** what telemetry and account data are collected, opt-out, beta application data, deletion.
- **Content:** static; sections "What we collect by default", "What we never collect", "Opting out", "Beta applications", "Deleting your account" (links to `/account`).
- **Not linked from** the beta form or the sign-in page; only the homepage footer.
