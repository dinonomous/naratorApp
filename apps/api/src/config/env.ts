import type { Db } from "../db";

// Bindings and vars come from wrangler.toml (types generated into worker-configuration.d.ts).
export type Env = Cloudflare.Env;

// What the middlewares put on the request context for the routes after them.
export type Variables = {
  db: Db;
  userId: string;
  role: string | undefined;
  via: "bearer" | "cookie";
};

export type AppEnv = { Bindings: Env; Variables: Variables };
