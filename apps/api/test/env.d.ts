// Augments the generated Cloudflare.Env (worker-configuration.d.ts) with the
// one binding that only exists in the pool-workers test env — see
// test/apply-migrations.ts and vitest.config.ts's `bindings.TEST_MIGRATIONS`.
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: { name: string; queries: string[] }[];
  }
}
