#!/usr/bin/env bash
# Push the API's secrets from the root .env to BOTH places production reads them from:
#   - the GitHub `production` environment (every deploy-api.yml run re-uploads these to the Worker)
#   - the live Worker `narator-api-production` (so a change applies now, without a deploy)
# Keeping the two identical is the whole point: a deploy uploading a different BETTER_AUTH_SECRET
# makes the stored JWKS key undecryptable and every desktop sign-in fails with HTTP 500.
# TURNSTILE_SECRET_KEY comes from Terraform, which owns the widget.
#
# Usage (repo root): scripts/sync-secrets.sh
set -euo pipefail
cd "$(dirname "$0")/.."

set -a; . ./.env; set +a
export CLOUDFLARE_API_TOKEN="$CLOUDFLARE_DEPLOY_TOKEN" CLOUDFLARE_ACCOUNT_ID TF_TOKEN_app_terraform_io

TURNSTILE_SECRET_KEY="$(terraform -chdir=infra output -raw turnstile_secret)"

for k in BETTER_AUTH_SECRET GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET RESEND_API_KEY TURNSTILE_SECRET_KEY BETA_NOTIFY_TO MODEL_KEY_MASTER; do
  v="${!k:-}"
  [ -n "$v" ] || { echo "✗ $k is empty in .env — fill it in first" >&2; exit 1; }
  printf %s "$v" | gh secret set "$k" --env production
  printf %s "$v" | pnpm -s -C apps/api exec wrangler secret put "$k" --env production >/dev/null
  echo "✓ $k"
done
echo "GitHub production environment and narator-api-production are in sync."
