import { Hono } from "hono";
import { requireAdmin, requireUser } from "../middlewares/auth";
import { answerSchema, inviteApplicant, listApplications, submitApplication } from "../services/beta";
import type { AppEnv } from "../config/env";

export const betaRoute = new Hono<AppEnv>();

betaRoute.post("/beta/applications", requireUser, async (c) => {
  const parsed = answerSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_body" }, 400);

  const result = await submitApplication(c.get("db"), c.env, c.get("userId"), parsed.data);
  if ("error" in result) return c.json(result, 404);
  return c.json({ ok: true, status: result.status });
});

betaRoute.get("/admin/beta", requireUser, requireAdmin, async (c) => {
  return c.json({ applications: await listApplications(c.get("db")) });
});

betaRoute.post("/admin/beta/:userId/invite", requireUser, requireAdmin, async (c) => {
  const result = await inviteApplicant(c.get("db"), c.env, c.req.param("userId"));
  if ("error" in result) return c.json(result, 404);
  return c.json({ ok: true });
});
