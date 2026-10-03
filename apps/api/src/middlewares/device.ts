import { createMiddleware } from "hono/factory";
import { checkDevice } from "../services/devices";
import type { AppEnv } from "../config/env";

// Bearer callers (the desktop) must name a live device of theirs in X-Device-Id. Cookie sessions (the web
// app) have no device and pass through, so a route that must be desktop-only checks `via` itself.
export const requireDevice = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get("via") !== "bearer") return next();

  const deviceId = c.req.header("x-device-id");
  if (!deviceId) return c.json({ error: "device_unknown" }, 403);

  const result = await checkDevice(c.get("db"), {
    userId: c.get("userId"),
    deviceId,
    ip: c.req.header("cf-connecting-ip") ?? null,
    country: c.req.header("cf-ipcountry") ?? null,
  });
  if (result !== "ok") return c.json({ error: result }, 403);
  return next();
});
