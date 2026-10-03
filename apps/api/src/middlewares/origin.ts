import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../config/env";

// Hono's csrf() only inspects form content types, not JSON, so a manual Origin check replaces it here; bearer requests skip it (no forgeable cookie).
export const requireSameOrigin = createMiddleware<AppEnv>(async (c, next) => {
  const isBearer = c.req.header("authorization")?.startsWith("Bearer ");
  const isMutating = !["GET", "HEAD", "OPTIONS"].includes(c.req.method);
  if (!isBearer && isMutating && c.req.header("origin") !== c.env.WEB_ORIGIN) {
    return c.json({ error: "forbidden_origin" }, 403);
  }
  return next();
});
