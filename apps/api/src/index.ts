import { Hono } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { createAuth } from "./auth";
import { meRoute } from "./routes/me";
import { devicesRoute } from "./routes/devices";
import { eventsRoute } from "./routes/events";
import { betaRoute } from "./routes/beta";
import { modelsRoute } from "./routes/models";
import { requireSecrets } from "./secrets";
import type { Env } from "./env.d.ts";
import type { Variables } from "./middleware";

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

app.use("*", secureHeaders());
app.use("*", (c, next) => cors({ origin: c.env.WEB_ORIGIN, credentials: true })(c, next));
app.use("*", requireSecrets);

app.on(["GET", "POST"], "/api/auth/*", (c) => createAuth(c.env).handler(c.req.raw));

// Hono's csrf() only inspects form content types, not JSON, so a manual Origin check replaces it here; bearer requests skip it (no forgeable cookie).
app.use("/v1/*", async (c, next) => {
  const isBearer = c.req.header("authorization")?.startsWith("Bearer ");
  const isMutating = !["GET", "HEAD", "OPTIONS"].includes(c.req.method);
  if (!isBearer && isMutating && c.req.header("origin") !== c.env.WEB_ORIGIN) {
    return c.json({ error: "forbidden_origin" }, 403);
  }
  return next();
});

const v1 = new Hono<{ Bindings: Env; Variables: Variables }>();
v1.route("/", meRoute);
v1.route("/", devicesRoute);
v1.route("/", eventsRoute);
v1.route("/", betaRoute);
v1.route("/", modelsRoute);
app.route("/v1", v1);

app.get("/health", (c) => c.json({ ok: true }));

export default app;
