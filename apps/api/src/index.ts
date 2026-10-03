import { Hono } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { createAuth } from "./services/auth";
import { meRoute } from "./routes/me";
import { devicesRoute } from "./routes/devices";
import { eventsRoute } from "./routes/events";
import { betaRoute } from "./routes/beta";
import { modelsRoute } from "./routes/models";
import { requireSecrets } from "./middlewares/secrets";
import { requireSameOrigin } from "./middlewares/origin";
import type { AppEnv } from "./config/env";

const app = new Hono<AppEnv>();

app.use("*", secureHeaders());
app.use("*", (c, next) => cors({ origin: c.env.WEB_ORIGIN, credentials: true })(c, next));
app.use("*", requireSecrets);

app.on(["GET", "POST"], "/api/auth/*", (c) => createAuth(c.env).handler(c.req.raw));

app.use("/v1/*", requireSameOrigin);
// 2 MB fits the largest valid /v1/events batch (200 events x 8 KB props); zod caps the fields after parsing.
app.use("/v1/*", bodyLimit({ maxSize: 2 * 1024 * 1024 }));

const v1 = new Hono<AppEnv>();
v1.route("/", meRoute);
v1.route("/", devicesRoute);
v1.route("/", eventsRoute);
v1.route("/", betaRoute);
v1.route("/", modelsRoute);
app.route("/v1", v1);

app.get("/health", (c) => c.json({ ok: true }));

app.notFound((c) => c.json({ error: "not_found" }, 404));

// One JSON line per crash (Workers Logs indexes the fields); cf-ray is the id a user can quote back.
app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  const reqId = c.req.header("cf-ray") ?? crypto.randomUUID();
  console.error(
    JSON.stringify({
      level: "error",
      reqId,
      method: c.req.method,
      path: c.req.path,
      userId: c.get("userId"),
      msg: err.message,
      stack: err.stack,
    }),
  );
  return c.json({ error: "internal", reqId }, 500);
});

export default app;
