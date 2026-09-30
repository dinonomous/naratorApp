# Architecture of `apps/web`

How the Next 16 app is laid out, which parts run on the server or in the browser, and how it talks to the Worker API.

## Key files

| Path | Role |
|---|---|
| `apps/web/app/layout.tsx` | Root layout: loads four Google fonts, sets site metadata, renders `<body>` |
| `apps/web/app/globals.css` | Tailwind 4 import, design tokens, `@theme inline` bridge |
| `apps/web/lib/auth-client.ts` | Better Auth client (oauth-provider + email-OTP plugins, `credentials: "include"`) |
| `apps/web/lib/beta.ts` | Beta answer types, option lists, labels, `Status` |
| `apps/web/lib/utils.ts` | Re-exports `cn` from the `cn` npm package |
| `apps/web/components/ui/button.tsx`, `apps/web/components/ui/input.tsx` | shadcn components (only two installed) |
| `apps/web/next.config.ts` | Empty config (`{}`) |
| `apps/web/tsconfig.json` | `@/*` maps to the app root; `e2e` excluded from the app typecheck |
| `apps/api/src/index.ts` | The other side: CORS, Origin check on `/v1/*` |

## Directory layout

```
apps/web/
  app/
    layout.tsx            server component, fonts + <html>
    globals.css
    page.tsx              /            server component, composes app/_home/*
    _home/                homepage sections (private folder, not a route)
    sign-in/page.tsx      /sign-in     "use client"
    account/page.tsx      /account     "use client"
    consent/page.tsx      /consent     "use client"
    desktop/signed-in/page.tsx  /desktop/signed-in  server component (static)
    beta/page.tsx         /beta        server wrapper -> BetaForm.tsx ("use client")
    admin/beta/page.tsx   /admin/beta  server wrapper -> AdminBeta.tsx ("use client")
    privacy/page.tsx      /privacy     server component (static)
  components/ui/          shadcn button + input
  lib/                    auth-client, beta, utils
  public/home/            homepage media (about 8 MB)
  e2e/                    Playwright specs
```

The `_home` folder starts with an underscore, so Next treats it as a private folder: nothing in it becomes a route.

## Server vs client components

| Kind | Files | Why |
|---|---|---|
| Server (default, no directive) | `app/layout.tsx`, `app/page.tsx`, `app/_home/*` except the two below, `app/desktop/signed-in/page.tsx`, `app/privacy/page.tsx`, `app/beta/page.tsx`, `app/admin/beta/page.tsx` | Static markup; page files export `metadata` (which only server components can) |
| Client (`"use client"`) | `app/sign-in/page.tsx`, `app/account/page.tsx`, `app/consent/page.tsx`, `app/beta/BetaForm.tsx`, `app/admin/beta/AdminBeta.tsx`, `app/_home/HeroStage.tsx`, `app/_home/NarratorTabs.tsx`, `app/_home/media.tsx` | State, effects, `fetch` with cookies, Turnstile widget, video/IntersectionObserver |

Pattern for pages that need both metadata and interactivity: a thin server `page.tsx` exports `metadata` and renders a client component (`BetaForm`, `AdminBeta`). `/sign-in`, `/account` and `/consent` are client pages directly, so they carry no page-specific metadata and inherit the root title "Narrator".

Nothing in the app fetches on the server. Auth-dependent pages render nothing (`return null`) or a skeleton-less blank until the client `fetch` resolves; there is no server-side session check, and no middleware.

## `lib/`

- `auth-client.ts`: `createAuthClient` with `baseURL = NEXT_PUBLIC_API_URL`, plugins `oauthProviderClient()` and `emailOTPClient()`, and `fetchOptions: { credentials: "include" }`. `oauthProviderClient` attaches a signed `oauth_query` (the pending `/oauth2/authorize` request) to every auth call, which is how the API knows to resume that request after sign-in. Better Auth's `basePath` is `/api/auth` on the API side, which the client's default matches.
- `beta.ts`: string-literal unions (`Platform`, `Size`, `Method`, `Genre`, `Volume`, `Lang`, `Os`, `Status`), the `Answers` shape, `*_OPTIONS` arrays and `*Label()` helpers. Shared by the form (sends) and the admin page (displays) so keys and labels cannot drift. The real validation is the zod schema in `apps/api/src/routes/beta.ts`; this file is a hand-maintained mirror.

## Environment variables

| Name | Where set | Used by |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | `.env.local` locally; Terraform (`vercel_project_environment_variable.api_url`) in Vercel: `https://narrator-api.<domain>` | `lib/auth-client.ts`, and the raw `fetch` calls in `account`, `beta/BetaForm.tsx`, `admin/beta/AdminBeta.tsx` |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | `.env.local`; Terraform, from `cloudflare_turnstile_widget.narrator.sitekey` | `sign-in/page.tsx` and `beta/BetaForm.tsx` |

Both are public by design and inlined into the client bundle at build time. There are no server-only secrets in this app. Only `production` and `preview` targets are managed; nothing for `development` (use `.env.local`).

## Talking to the API

```
 Browser (narrator.dineshwar.me)                 Worker (narrator-api.dineshwar.me)
 ------------------------------                  ---------------------------------
  authClient.*  ---- POST /api/auth/... ------->  Better Auth (sessions, OTP, Google,
  (credentials: include)                           oauth-provider, captcha check)
  fetch(/v1/me, /v1/devices, ...) ------------->  Hono routes, requireUser (cookie)
  fetch(/v1/beta/applications) --------------->   zod-validated upsert
  fetch(/v1/admin/beta...) ------------------->   admin role only
        ^                                          |
        |  Set-Cookie: better-auth.session_token   |
        +------------------------------------------+   host-only on narrator-api.*
  Turnstile widget --> challenges.cloudflare.com; token sent as header
                       `x-captcha-response`, verified by the API's captcha plugin
```

Facts that make this work (all from `apps/api`, `wrangler.toml` and `src/index.ts`):

- **Cross-origin, same-site.** `narrator.dineshwar.me` and `narrator-api.dineshwar.me` are different origins but the same site, so `SameSite=Lax` cookies ride along on `fetch(..., { credentials: "include" })`. Every call from this app passes `credentials: "include"`.
- **Host-only cookie.** `COOKIE_DOMAIN` is `""` in both local and production config, so Better Auth does not enable `crossSubDomainCookies`: the session cookie belongs to the API host only. The web app can never read it (it is `httpOnly`, and not on its host); it only causes the browser to attach it to requests to the API. Consequence: the web app cannot know whether you are signed in without asking the API (`GET /v1/me`).
- **CORS.** The API allows exactly one origin, `WEB_ORIGIN` (`http://localhost:3000` locally, `https://narrator.dineshwar.me` in production), with credentials. A different dev origin (a preview URL, `127.0.0.1`) is blocked.
- **CSRF.** For cookie-authenticated mutating `/v1/*` requests the API requires the `Origin` header to equal `WEB_ORIGIN`, else `403 forbidden_origin`. Browsers set `Origin` automatically on cross-origin POST/DELETE, so the web app needs no extra code. Bearer (desktop) requests skip this.
- **Better Auth `trustedOrigins`** is `[WEB_ORIGIN]`.
- **Captcha.** The API's captcha plugin protects `/sign-in/social`, `/sign-in/email-otp` and `/email-otp/send-verification-otp`; the client sends the Turnstile token in the `x-captcha-response` header (see [auth-flows.md](auth-flows.md)).

Two ways of calling the API coexist, deliberately unmixed:

| Style | Used for |
|---|---|
| `authClient.*` (Better Auth client) | Anything under `/api/auth`: send OTP, verify OTP, Google, sign out, oauth consent |
| Raw `fetch` to `${API_URL}/v1/...` | The app's own JSON routes: `me`, `devices`, `me/sign-out-everywhere`, `beta/applications`, `admin/beta` |

## Gotchas

- There is no shared fetch helper. Each page repeats `fetch(`${API_URL}/v1/...`, { credentials: "include" })`, so a missing `credentials` option silently turns a call into a 401.
- Because pages fetch after mount, a signed-out visitor to `/account` sees a blank page for one round trip before being redirected to `/sign-in`.
- No page-level error boundary or `loading.tsx`; failures are handled per page (see [routes.md](routes.md)).
- The app is light-only in practice: `globals.css` defines a `.dark` block and a `dark` custom variant, but nothing ever adds the class (see [styling.md](styling.md)).
