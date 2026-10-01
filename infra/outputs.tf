output "d1_database_id" {
  description = "Paste into apps/api/wrangler.toml's [[env.production.d1_databases]] database_id."
  value       = cloudflare_d1_database.narator.uuid
}

output "turnstile_sitekey" {
  description = "Public Turnstile site key (also wired into the Vercel env var)."
  value       = cloudflare_turnstile_widget.narrator.sitekey
}

output "turnstile_secret" {
  description = "Turnstile secret key, for the GitHub production secret TURNSTILE_SECRET_KEY."
  value       = cloudflare_turnstile_widget.narrator.secret
  sensitive   = true
}

output "releases_url" {
  description = "Public base URL of the desktop release feed (electron-builder.yml publish.url is <this>/stable/)."
  value       = "https://${cloudflare_r2_custom_domain.releases.domain}"
}
