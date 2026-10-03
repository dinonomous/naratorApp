import type { MiddlewareHandler } from "hono";
import { missingSecrets } from "../config/secrets";
import type { Env } from "../config/env";

// A missing secret doesn't fail loudly on its own: Better Auth falls back to a built-in secret (and
// encrypts the JWKS signing key with it), captcha/Google return a bare 500 "UNKNOWN_ERROR". So refuse
// to serve anything, /health included, which is what the deploy check probes.
export const requireSecrets: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const missing = missingSecrets(c.env);
  if (missing.length === 0) return next();
  console.error(`Worker secrets missing: ${missing.join(", ")}`);
  return c.json({ error: "server_misconfigured" }, 503);
};
