# Closed beta

This document covers `apps/api/src/routes/beta.ts` and `apps/api/src/services/beta.ts`: how applications are submitted and stored, how an admin reviews and invites, the notification emails, and how all of it connects to roles and the device gate.

## Key files

| Path | Role |
|---|---|
| `apps/api/src/routes/beta.ts` | Application, admin list and invite routes (HTTP) |
| `apps/api/src/services/beta.ts` | `answerSchema`, upsert, invite, emails; `sendOrLog` (best-effort wrapper over `services/mail.ts` `sendMail`) |
| `apps/api/src/routes/devices.ts` | The `BETA_CLOSED` gate on `POST /v1/devices` |
| `apps/api/src/db/schema.ts` | `beta_applications`, `user.role` |
| `apps/api/tests/beta.test.ts` | Validation, upsert, email, admin and gate tests |
| `apps/web` (beta form and admin page) | The callers; the answer contract is in `../HOMEPAGE.md` section 7 |

## How the pieces fit

```
web /beta form --POST /v1/beta/applications--> beta_applications (pending)
                                                  |  emails: notify BETA_NOTIFY_TO, ack to applicant (first submit)
admin (role=admin) --GET /v1/admin/beta-------->  list
admin --POST /v1/admin/beta/:userId/invite----->  status=invited, user.role=beta, invite email
                                                  |
tester's desktop: token refresh picks up role=beta (<=15 min) -> POST /v1/devices succeeds
                  (BETA_CLOSED=true requires role beta|admin) -> device registered -> GET /v1/models works -> keys
```

There is no public download: uninvited users can sign in and even apply, but cannot register a device, so they never get model keys.

## Applications: `POST /v1/beta/applications`

- Requires a signed-in user (bearer or cookie). The applicant's email is **always the user row's**, never taken from the body; the schema is `.strict()`, so an `email` field (or any unknown key) is a `400`.
- Validated with zod: name trimmed 1-80; `platforms` array of enumerated values; optional `link` (<=200); `size`, `method`, `volume`, `lang`, `os` enums; `genres` at least one enumerated value; optional `langOther` (<=40) and `notes` (<=2000). Full list in [endpoints.md](endpoints.md#post-v1betaapplications).
- One application per user (`user_id` unique). First submit inserts with `status: "pending"`; later submits overwrite `answers` and `updated_at` and **never change `status`**. So an invited user resubmitting stays invited.
- Response `{ ok: true, status }` where `status` is the state before this submit.

### Emails

| Trigger | To | Subject | Body |
|---|---|---|---|
| Any submit, if `BETA_NOTIFY_TO` is set | `BETA_NOTIFY_TO` | `Beta application: <name>` (first) or `Beta application updated: <name>` | Plain-text dump of the answers plus the user's real email |
| First submit only | applicant | `You're on the list` | Plain-text acknowledgement |
| Invite | applicant | `You're in the Narrator beta` | `You're in! Download it here: <BETA_DOWNLOAD_URL>` or "The download link follows in a separate email." |

`sendOrLog` is **best effort**: it never throws and never fails the request. With no `RESEND_API_KEY` it logs the email to the console (dev). A Resend error or exception is logged with `console.error` and swallowed, so the application row is kept and the caller still gets `200`. It is a separate function from the OTP sender in `auth.ts` on purpose: an OTP send failure must surface, a notification failure must not, and one shared helper would need a flag for that.

Emails are plain text with no HTML (a test asserts it), which also means user-provided answers cannot inject markup into the notification.

## Admin: list and invite

- Guard: `requireUser` then `requireAdmin` (`role === "admin"`, else `403 forbidden`). Role comes from the JWT claim (bearer) or the user row (cookie).
- `GET /v1/admin/beta`: all applications joined with the user's email, newest first.
- `POST /v1/admin/beta/:userId/invite`: `404` if there is no application **or** no user; otherwise sets the application to `invited`, sets `user.role = 'beta'` unless the user is already `admin`, then emails. Idempotent (a second invite re-sends the email).

There is **no API route to decline** an application or to revoke beta access. `declined` appears only in a schema comment and in `apps/api/README.md`. Revoking is done by SQL (`UPDATE user SET role = NULL ...`), and takes effect for a bearer caller only when their token refreshes, and never removes devices already registered.

## Becoming admin

There is no route to grant `admin`. After the first sign-in on the web, run (production):

```
pnpm -C apps/api exec wrangler d1 execute narator --remote --env production \
  --command "UPDATE user SET role='admin' WHERE email='<you>'"
```

with the deploy token exported as in [../INFRA.md](../INFRA.md). Use `--local` for dev.

## Relationship to the gate and roles

| Piece | Effect |
|---|---|
| `BETA_CLOSED = "true"` (production) | `POST /v1/devices` returns `403 beta_invite_required` unless role is `beta` or `admin` |
| `role = beta` | Set by invite; passes the gate; no admin powers |
| `role = admin` | Passes the gate and can list and invite |
| Public launch | Set `BETA_CLOSED = "false"` in `wrangler.toml` `[env.production.vars]` and deploy |

Details in [authorization-and-devices.md](authorization-and-devices.md#the-beta-gate-beta_closed).

## Gotchas

- **Role rides in the JWT.** A fresh invite works after the tester's token refreshes (at most 15 minutes) or after the desktop force-refreshes ("Check again").
- **Users deleting their account delete their application** (cascade), so they can re-apply.
- **A spoofed-email attempt is rejected by design** (strict schema); test `400s an unknown key` pins it.
- **The admin list is unpaginated.** Fine for a closed beta.
- **The invite email link:** `BETA_DOWNLOAD_URL` is empty in production, so the invite tells testers a link follows separately.
