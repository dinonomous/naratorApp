import type { Env } from "./env";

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
