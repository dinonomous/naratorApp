import { Hono } from "hono";
import { eq } from "drizzle-orm";
import * as schema from "../db/schema";
import { requireUser } from "../middleware";
import type { Env } from "../env.d.ts";
import type { Variables } from "../middleware";

export const meRoute = new Hono<{ Bindings: Env; Variables: Variables }>();

meRoute.get("/me", requireUser, async (c) => {
  const db = c.get("db");
  const [user] = await db.select().from(schema.user).where(eq(schema.user.id, c.get("userId"))).limit(1);
  if (!user) return c.json({ error: "not_found" }, 404);
  return c.json({
    id: user.id,
    email: user.email,
    name: user.name,
    image: user.image ?? null,
    role: user.role ?? "user",
    plan: "free",
  });
});

meRoute.delete("/me", requireUser, async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");
  // FK `onDelete: cascade` on devices/audit_log/events clears them.
  await db.delete(schema.user).where(eq(schema.user.id, userId));
  return c.json({ ok: true });
});

// Revokes every web session and every desktop refresh/access token for this
// user — the "sign out everywhere" button. The Origin check in index.ts
// already covers cookie-authenticated writes; bearer requests need it too
// (a stolen desktop token could otherwise use this to nuke the real owner's
// other sessions, but that's true of every /v1 write a bearer token can
// make, so no extra check here).
meRoute.post("/me/sign-out-everywhere", requireUser, async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");
  await db.delete(schema.session).where(eq(schema.session.userId, userId));
  await db.delete(schema.oauthRefreshToken).where(eq(schema.oauthRefreshToken.userId, userId));
  await db.delete(schema.oauthAccessToken).where(eq(schema.oauthAccessToken.userId, userId));
  await db.insert(schema.auditLog).values({
    id: crypto.randomUUID(),
    userId,
    deviceId: null,
    kind: "logout",
    at: new Date(),
    meta: { everywhere: true },
  });
  return c.json({ ok: true });
});
