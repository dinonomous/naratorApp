# Closed-beta application and admin review

The `/beta` application form, what it submits and to which endpoint, the application statuses, and the `/admin/beta` review page.

## Key files

| Path | Role |
|---|---|
| `apps/web/app/beta/page.tsx` | Server page: metadata + `<BetaForm />` |
| `apps/web/components/beta/BetaForm.tsx` | The whole form: step machine, OTP, captions, submit |
| `apps/web/app/beta/beta.module.css` | Form styling (ported from the design prototype) |
| `apps/web/lib/beta.ts` | Answer types, option lists, label helpers, `Status` |
| `apps/web/app/admin/beta/page.tsx`, `apps/web/components/admin/AdminBeta.tsx` | Admin list + Invite |
| `apps/api/src/routes/beta.ts` | Application and admin endpoints |
| `apps/api/src/services/beta.ts` | Server validation (authoritative `answerSchema`), upsert, invite, emails |
| `apps/web/e2e/beta.spec.ts` | Tests |
| `docs/HOMEPAGE.md` | Design history and the "Answer contract" (section 7) |

## Why the form exists

Production runs with `BETA_CLOSED="true"`: the API refuses `POST /v1/devices` (403 `beta_invite_required`) unless the user's role is `beta` or `admin`, so a desktop install cannot get model keys. The form collects applications; an admin invites people, which sets their role to `beta`. An invite reaches an installed desktop on its next token refresh (up to 15 minutes). See `apps/api/README.md`.

## The form (`/beta`)

One client component, one integer `step`:

| Step | Screen | Notes |
|---|---|---|
| 0 | Welcome | "Let's go" |
| 1 | Name | Required, trimmed |
| 2 | Email | Skipped if already signed in (shows the signed-in email with "Not you? Sign out"); otherwise validated with a loose regex, then sends a code |
| 3 | 6-digit code | Digits only, 6 boxes over one hidden input; 30 s resend countdown; "Wrong email? Change it" goes back to 2 |
| 4 | Platforms | Multi-select, optional; also has an optional channel link (`type="url"`) |
| 5 | Channel size | Single, required |
| 6 | Method today | Single, required |
| 7 | Genres | Multi, at least one |
| 8 | Chapters per week | Single, required |
| 9 | Narration language | Single, required; "Something else" reveals a free-text field |
| 10 | OS | Single, required |
| 11 | Notes | Optional textarea; the OK button reads "Skip and send" when empty |
| 12 | Done | "You're on the list", summary, "Edit my answers" |

The progress strip shows "Question n of 10" because steps 2 and 3 count as one question (`QNUM` maps step to number).

Behaviour worth knowing:

- **Session shortcut.** On mount the form calls `GET /v1/me`; a 200 sets `signedIn` and the email, so steps 2-3 are skipped. Verifying the code creates the session (cookie), so the form never needs a separate sign-in.
- **Keyboard first.** Enter advances; Ctrl/Cmd+Enter submits on the notes step; pressing a letter selects the option with that letter (A, B, ...); single-choice questions auto-advance after 420 ms (except language "other"). The root `div` handles `onKeyDown`; option buttons are the one case where Enter is not deferred to the native click. Every step change moves focus to the element with `data-autofocus`.
- **Captions.** The right-hand panel ("Narrated live by The Riot") is a `caption(step, ...)` function returning a joke line per step and answer. Pure copy; tone context is in `docs/HOMEPAGE.md` section 6.1.
- **Turnstile** mounts only when `step === 2 && !signedIn` or `step === 3`. Same single-use token discipline as `/sign-in` ([auth-flows.md](auth-flows.md)).
- **Back** from step 4 jumps to step 2, not 3, so nobody re-verifies a code.
- **Edit my answers** on the done screen goes to step 4; walking forward and resubmitting re-POSTs (the API upserts).

## What is submitted

`submitApplication()` in `apps/web/services/beta.ts` (`POST /v1/beta/applications`, `credentials: "include"`), JSON body of type `Answers` from `apps/web/lib/beta.ts`:

| Field | Type | Required | Values |
|---|---|---|---|
| `name` | string | yes | trimmed free text |
| `platforms` | `Platform[]` | yes (may be empty) | `youtube shorts tiktok reels facebook other` |
| `link` | string | no | omitted when blank; not validated as a URL beyond the input's `type="url"` |
| `size` | enum | yes | `idea lt1k 1k_10k 10k_100k 100k_plus` |
| `method` | enum | yes | `by_hand editor ai_tool not_started` |
| `genres` | `Genre[]` | yes (at least one in the UI) | `action power_fantasy murim romance drama horror comedy isekai other` |
| `volume` | enum | yes | `1_5 5_20 20_50 50_plus` |
| `lang` | enum | yes | `en hi both other` |
| `langOther` | string | no | sent only when `lang === "other"` and non-blank |
| `os` | enum | yes | `windows macos linux unsure` |
| `notes` | string | no | omitted when blank |

The email is never in the body: the API takes it from the signed-in user row. The API validates with zod and rejects unknown keys, so adding a field means changing `apps/api/src/services/beta.ts` first, then `lib/beta.ts` and the form.

Response: `{ ok: true, status }`, where `status` is the row's status before this submit (submitting never changes status). The form shows "You're already invited" text when that is `invited`. Submit failures:

| Result | Form behaviour |
|---|---|
| network error | "Couldn't reach the server..." + Retry |
| 401 | back to step 2 with "Your session expired" and `signedIn = false` |
| other non-OK | "Something went wrong sending that. Try again." + Retry |

## Statuses

`Status = "pending" | "invited" | "declined"` (`STATUS_LABELS` in `lib/beta.ts`). New applications are `pending`. Only `invited` is reachable from the UI: the invite endpoint sets the application to `invited` and the user's role to `beta` (never downgrading `admin`), and is idempotent. Nothing in the web app sets `declined`.

The API also sends email (applicant confirmation, an admin notification via `BETA_NOTIFY_TO`, and the invite email, per `docs/HOMEPAGE.md` stage 1); that is API-side and not visible here.

## Admin review (`/admin/beta`)

- **Role requirement:** the page relies entirely on the API. `GET /v1/admin/beta` returns 403 unless `user.role === "admin"`. There is no client-side role check, and the page shell is publicly reachable (marked `noindex`).
- **Becoming admin:** manual, in D1: `UPDATE user SET role='admin' WHERE email='...'` (command in `apps/api/README.md`; the e2e test does the same against local D1 with `dbExec`).
- **List:** newest first (API order). Columns: date, name, email, platforms, channel link, size, volume, language, OS, status, Invite button. `notes`, `method` and `genres` are in the payload but not shown.
- **Safe rendering of the link.** The channel link is applicant text. `safeHref()` prepends `https://` if there is no scheme, parses with `new URL`, and only accepts `http:`/`https:`; otherwise the text is shown unlinked. Links use `target="_blank" rel="noopener noreferrer"`. React text escaping does the rest; there is no `dangerouslySetInnerHTML`.
- **Language column:** for `other`, shows the free-text `langOther` (or "other").
- **Invite:** `POST /v1/admin/beta/:userId/invite`; on `res.ok` the row is updated locally to `invited`. On failure nothing is shown.
- **States:** see [routes.md](routes.md).

## Gotchas

- The option lists in `lib/beta.ts` must match the API's zod enums exactly; a drift shows up as a 400 on submit, which the form reports only as the generic "Something went wrong".
- The form file is large and step numbers are hard-coded in several places (`CHOICE_QUESTIONS[].step`, `QNUM`, `next()`, `back()`, the JSX conditionals, `okLabel`, `hintA`). Inserting a question means updating all of them.
- The e2e header comment references `docs/HOMEPAGE.md` section 7; the copy of the answer contract there is a design record, and `apps/api/src/services/beta.ts` wins on conflict.
