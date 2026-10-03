import { SELF, env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";

const saved = env.BETTER_AUTH_SECRET;
afterEach(() => {
  env.BETTER_AUTH_SECRET = saved;
});

describe("requireSecrets", () => {
  it("serves normally when every required secret is set", async () => {
    const res = await SELF.fetch("https://api.test/health");
    expect(res.status).toBe(200);
  });

  // Production once ran with no secrets at all: Better Auth fell back to its default secret and
  // sign-in 500'd with "UNKNOWN_ERROR". The guard turns that into a loud 503 the deploy check sees.
  it("refuses every route with 503 when one is missing", async () => {
    env.BETTER_AUTH_SECRET = "";
    for (const path of ["/health", "/api/auth/ok"]) {
      const res = await SELF.fetch(`https://api.test${path}`);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "server_misconfigured" });
    }
  });
});
