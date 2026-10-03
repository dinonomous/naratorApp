import { Hono } from "hono";
import { requireUser } from "../middlewares/auth";
import { requireDevice } from "../middlewares/device";
import { findDownloadableVersion, getManifest, MODELS_RATE_WINDOW_MS, recordDownload } from "../services/models";
import { isValidVersion } from "../utils/version";
import type { AppEnv } from "../config/env";

export const modelsRoute = new Hono<AppEnv>();

modelsRoute.get("/models", requireUser, requireDevice, async (c) => {
  // requireDevice skips the device check for a cookie session (via !== "bearer"),
  // so this route must refuse it itself — keys must never reach the web app.
  if (c.get("via") !== "bearer") return c.json({ error: "bearer_required" }, 403);

  const appVersion = c.req.header("x-app-version");
  if (!appVersion || !isValidVersion(appVersion)) return c.json({ error: "invalid_app_version" }, 400);

  const result = await getManifest(c.get("db"), c.env, {
    userId: c.get("userId"),
    deviceId: c.req.header("x-device-id")!, // requireDevice already validated this
    appVersion,
  });
  if ("error" in result) {
    c.header("Retry-After", String(MODELS_RATE_WINDOW_MS / 1000));
    return c.json(result, 429);
  }
  if ("updateRequired" in result) return c.json({ minAppVersion: c.env.MIN_APP_VERSION, updateRequired: true });
  return c.json({ minAppVersion: c.env.MIN_APP_VERSION, models: result.models });
});

function resolveRange(obj: R2ObjectBody): { offset: number; length: number } | null {
  if (!obj.range) return null;
  if ("suffix" in obj.range && obj.range.suffix !== undefined) return { offset: obj.size - obj.range.suffix, length: obj.range.suffix };
  const offset = "offset" in obj.range && obj.range.offset !== undefined ? obj.range.offset : 0;
  const length = "length" in obj.range && obj.range.length !== undefined ? obj.range.length : obj.size - offset;
  return { offset, length };
}

modelsRoute.get("/models/:name/:version/blob", requireUser, requireDevice, async (c) => {
  if (c.get("via") !== "bearer") return c.json({ error: "bearer_required" }, 403);

  const { name, version } = c.req.param();
  const row = await findDownloadableVersion(c.get("db"), name, version);
  if (!row) return c.json({ error: "not_found" }, 404);

  const obj = await c.env.MODELS.get(row.r2Key, { range: c.req.raw.headers });
  if (!obj) return c.json({ error: "not_found" }, 404);

  const range = c.req.header("range") ? resolveRange(obj) : null;
  await recordDownload(c.get("db"), {
    userId: c.get("userId"),
    deviceId: c.req.header("x-device-id")!,
    name,
    version,
    rangeStart: range?.offset ?? 0,
  });

  const headers = new Headers({
    ETag: `"${row.sha256}"`,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
  });

  if (range) {
    headers.set("Content-Length", String(range.length));
    headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${row.size}`);
    return new Response(obj.body, { status: 206, headers });
  }

  headers.set("Content-Length", String(row.size));
  return new Response(obj.body, { status: 200, headers });
});
