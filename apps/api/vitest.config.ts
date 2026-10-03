import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";

const migrations = await readD1Migrations("./drizzle");

export default defineConfig({
  test: {
    setupFiles: ["./tests/apply-migrations.ts"],
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          BETTER_AUTH_SECRET: "test-secret-at-least-32-bytes-long",
          GOOGLE_CLIENT_ID: "test-google-client-id",
          GOOGLE_CLIENT_SECRET: "test-google-client-secret",
          RESEND_API_KEY: "",
          TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
          BETA_NOTIFY_TO: "notify-test@example.com",
          // Fixed 32-byte key, base64 — only used to wrap/unwrap test fixtures.
          MODEL_KEY_MASTER: "dGVzdC1tb2RlbC1rZXktbWFzdGVyLTMyLWJ5dGVzISE=",
        },
      },
    }),
  ],
});
