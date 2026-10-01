import type { MiddlewareHandler } from "hono";
import type { Env } from "./env.d.ts";

// Worker secrets the API cannot run without. The same list is checked after every deploy in
// .github/workflows/deploy-api.yml and pushed by scripts/sync-secrets.sh — keep all three in step.
// RESEND_API_KEY is left out on purpose: empty is a supported dev mode that logs the email instead.
export const REQUIRED_SECRETS = [
  "BETTER_AUTH_SECRET",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "TURNSTILE_SECRET_KEY",
  "MODEL_KEY_MASTER",
] as const;

export const missingSecrets = (env: Env) => REQUIRED_SECRETS.filter((k) => !env[k]);

// A missing secret doesn't fail loudly on its own: Better Auth falls back to a built-in secret (and
// encrypts the JWKS signing key with it), captcha/Google return a bare 500 "UNKNOWN_ERROR". So refuse
// to serve anything, /health included, which is what the deploy check probes.
export const requireSecrets: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const missing = missingSecrets(c.env);
  if (missing.length === 0) return next();
  console.error(`Worker secrets missing: ${missing.join(", ")}`);
  return c.json({ error: "server_misconfigured" }, 503);
};
