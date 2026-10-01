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

# Resend's return path (bounces, SPF) is delegated to Resend by CNAME: they own the MX and SPF behind
# forge.rmta.net, so this zone holds no MX/SPF of its own for Resend. These two are exactly what the Resend
# dashboard lists (Domains → narrator.dineshwar.me → Enable Sending). They were created by Resend's Cloudflare
# auto-configure before Terraform managed them, hence the import blocks below.
# A CNAME may not share its name with any other record (RFC 1034), so never add an MX/TXT at send.narrator.
resource "cloudflare_dns_record" "resend_send" {
  zone_id = data.cloudflare_zone.this.zone_id
  name    = "send.narrator.${var.domain}"
  type    = "CNAME"
  content = "send.forge.rmta.net"
  ttl     = 3600
  proxied = false
}

# apne1 = the Tokyo region the Resend domain lives in (its feedback MX is ap-northeast-1).
resource "cloudflare_dns_record" "resend_rsend" {
  zone_id = data.cloudflare_zone.this.zone_id
  name    = "rsend.narrator.${var.domain}"
  type    = "CNAME"
  content = "rsend-apne1.forge.rmta.net"
  ttl     = 3600
  proxied = false
}

# One-time adoption of the records Resend's auto-configure created (2026-09-29). Safe to delete once applied.
import {
  to = cloudflare_dns_record.resend_send
  id = "c43b68121fb5a1fcf2ff350cad6d0182/945bbac538e25020bbdb6993205c044d"
}

import {
  to = cloudflare_dns_record.resend_rsend
  id = "c43b68121fb5a1fcf2ff350cad6d0182/56d5aec33c076851ac1db42d96a59fd9"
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

# Desktop installers and the electron-updater feed (<channel>/latest*.yml), PUBLIC on purpose:
# the app is useless without sign-in and models, which stay behind the API. Only CI's `release`
# environment can write here (.github/workflows/build.yml), with a token scoped to this bucket.
resource "cloudflare_r2_bucket" "releases" {
  account_id = var.cloudflare_account_id
  name       = "narator-releases"

  # Losing it breaks every installed app's update check.
  lifecycle {
    prevent_destroy = true
  }
}

# Adds one proxied DNS record, narrator-dl.<domain>, and nothing zone-wide.
resource "cloudflare_r2_custom_domain" "releases" {
  account_id  = var.cloudflare_account_id
  bucket_name = cloudflare_r2_bucket.releases.name
  domain      = "narrator-dl.${var.domain}"
  zone_id     = data.cloudflare_zone.this.zone_id
  enabled     = true
  min_tls     = "1.2"
}
