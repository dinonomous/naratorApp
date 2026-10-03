import { Hono } from "hono";
import { requireUser } from "../middlewares/auth";
import { deleteUser, getUser, signOutEverywhere } from "../services/users";
import type { AppEnv } from "../config/env";

export const meRoute = new Hono<AppEnv>();

meRoute.get("/me", requireUser, async (c) => {
  const user = await getUser(c.get("db"), c.get("userId"));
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
  await deleteUser(c.get("db"), c.get("userId"));
  return c.json({ ok: true });
});

// The "sign out everywhere" button. The Origin check (middlewares/origin.ts) covers cookie-authenticated
// writes; a stolen desktop token could use this to sign the real owner out, but that's true of every /v1
// write a bearer token can make, so no extra check here.
meRoute.post("/me/sign-out-everywhere", requireUser, async (c) => {
  await signOutEverywhere(c.get("db"), c.get("userId"));
  return c.json({ ok: true });
});
