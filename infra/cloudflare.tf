provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

# dineshwar.me is Dineshwar's personal domain — it hosts other things.
# Terraform only ever touches narrator-prefixed names under it; it never
# creates/destroys the zone and never sets zone-wide options (SSL mode,
# DNSSEC, etc.), which would affect every other site on the zone.
data "cloudflare_zone" "this" {
  filter = { name = var.domain }
}

# Vercel manages its own TLS/CDN, so this stays DNS-only (proxied = false) —
# proxying breaks Vercel's certificate issuance.
resource "cloudflare_dns_record" "narrator_web" {
  zone_id = data.cloudflare_zone.this.zone_id
  name    = "narrator.${var.domain}"
  type    = "CNAME"
  content = "cname.vercel-dns.com"
  ttl     = 3600
  proxied = false
}

resource "cloudflare_dns_record" "resend_mx" {
  zone_id  = data.cloudflare_zone.this.zone_id
  name     = "send.narrator.${var.domain}"
  type     = "MX"
  content  = var.resend_region_mx
  priority = 10
  ttl      = 3600
}

resource "cloudflare_dns_record" "resend_spf" {
  zone_id = data.cloudflare_zone.this.zone_id
  name    = "send.narrator.${var.domain}"
  type    = "TXT"
  content = "v=spf1 include:amazonses.com ~all"
  ttl     = 3600
}

resource "cloudflare_dns_record" "resend_dkim" {
  count   = var.resend_dkim != "" ? 1 : 0
  zone_id = data.cloudflare_zone.this.zone_id
  name    = "resend._domainkey.narrator.${var.domain}"
  type    = "TXT"
  content = var.resend_dkim
  ttl     = 3600
}

resource "cloudflare_dns_record" "dmarc" {
  zone_id = data.cloudflare_zone.this.zone_id
  name    = "_dmarc.narrator.${var.domain}"
  type    = "TXT"
  content = var.dmarc_rua != "" ? "v=DMARC1; p=none; rua=${var.dmarc_rua}" : "v=DMARC1; p=none;"
  ttl     = 3600
}

# Its id is committed into apps/api/wrangler.toml (see outputs.tf); wrangler
# owns migrations and the Worker that binds it, not Terraform. Name stays
# "narator" (no zone-wide effect — this is a database, not a DNS/zone
# resource) to match the existing binding in wrangler.toml.
resource "cloudflare_d1_database" "narator" {
  account_id = var.cloudflare_account_id
  name       = "narator"
  # Stated explicitly: the API reports it back, and leaving it unset shows a diff on every plan.
  read_replication = { mode = "disabled" }
}

resource "cloudflare_turnstile_widget" "narrator" {
  account_id = var.cloudflare_account_id
  name       = "narrator"
  domains    = ["narrator.${var.domain}", "localhost"]
  mode       = "managed"
}

# Encrypted model files. Private — no public access and no custom domain: the
# Worker's MODELS binding serves every byte through /v1/models/:name/:version/blob,
# behind sign-in + a registered device. apps/api/scripts/publish-model.ts uploads.
resource "cloudflare_r2_bucket" "models" {
  account_id = var.cloudflare_account_id
  name       = "narator-models"
}
