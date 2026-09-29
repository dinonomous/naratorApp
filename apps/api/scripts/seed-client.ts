// Registers the `narator-desktop` OAuth client (public, PKCE, loopback
// redirect) via `wrangler d1 execute`, since this script has no D1 binding of its own.
// Loopback port: RFC 8252 §7.3 any-port matching means the port below is never
// actually matched against (@better-auth/oauth-provider strips it before comparing);
// it's here only because redirectUris entries must be well-formed URIs.
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const REDIRECT_URI = "http://127.0.0.1:53682/callback";
// Matches wrangler.toml [vars] API_ORIGIN for --local; pass the real API origin for --remote.
const API_ORIGIN = process.env.API_ORIGIN ?? "http://localhost:8787";
const now = Date.now();
const clientRowId = randomUUID();

const sql = `
INSERT INTO oauth_resource (id, identifier, name, disabled, created_at, updated_at, policy_version)
VALUES ('${randomUUID()}', '${API_ORIGIN}', 'narator-api', 0, ${now}, ${now}, 1)
ON CONFLICT(identifier) DO NOTHING;

INSERT INTO oauth_client (
  id, client_id, token_endpoint_auth_method, require_pkce, skip_consent,
  application_type, scopes, grant_types, response_types, redirect_uris,
  name, disabled, created_at, updated_at
) VALUES (
  '${clientRowId}', 'narator-desktop', 'none', 1, 1,
  'native', '["openid","offline_access"]', '["authorization_code","refresh_token"]', '["code"]',
  '["${REDIRECT_URI}"]', 'Narator Desktop', 0, ${now}, ${now}
)
ON CONFLICT(client_id) DO UPDATE SET
  token_endpoint_auth_method = excluded.token_endpoint_auth_method,
  require_pkce = excluded.require_pkce,
  skip_consent = excluded.skip_consent,
  application_type = excluded.application_type,
  scopes = excluded.scopes,
  grant_types = excluded.grant_types,
  response_types = excluded.response_types,
  redirect_uris = excluded.redirect_uris,
  updated_at = ${now};

INSERT INTO oauth_client_resource (id, client_id, resource_id, created_at)
VALUES ('${randomUUID()}', 'narator-desktop', '${API_ORIGIN}', ${now})
ON CONFLICT DO NOTHING;
`;

const remote = process.argv.includes("--remote");
execFileSync(
  "pnpm",
  // Remote means production: the top-level D1 binding holds only a local placeholder id.
  ["exec", "wrangler", "d1", "execute", "narator", ...(remote ? ["--remote", "--env", "production"] : ["--local"]), "--command", sql, "-y"],
  { stdio: "inherit", cwd: join(import.meta.dirname, "..") },
);
