variable "domain" {
  description = "The zone, already on Cloudflare. This is Dineshwar's personal domain — it hosts other things, so Terraform only ever touches narrator-prefixed names under it, never the zone itself."
  type        = string
  default     = "dineshwar.me"
}

variable "cloudflare_api_token" {
  description = "Terraform's Cloudflare token: Zone:Read, DNS:Edit, D1:Edit, Turnstile:Edit — scoped to the dineshwar.me zone."
  type        = string
  sensitive   = true
}

variable "cloudflare_account_id" {
  description = "Cloudflare account id that owns the zone, D1 database and Turnstile widget."
  type        = string
}

variable "vercel_api_token" {
  description = "Terraform's Vercel token."
  type        = string
  sensitive   = true
}

variable "vercel_team_id" {
  description = "Vercel team id, if the project lives under a team rather than a personal account."
  type        = string
  default     = null
}

variable "github_repo" {
  description = "GitHub repo as owner/name, for Vercel's git integration."
  type        = string
  default     = "dinonomous/naratorApp"
}

variable "resend_dkim" {
  description = "The DKIM TXT value Resend shows when adding narrator.<domain>. No default — unset until Resend hands it out (see docs/INFRA.md)."
  type        = string
}

variable "resend_region_mx" {
  description = "Resend's inbound MX target for the send.narrator subdomain."
  type        = string
  default     = "feedback-smtp.ap-northeast-1.amazonses.com"
}

variable "dmarc_rua" {
  description = "Optional mailto: URI for DMARC aggregate reports."
  type        = string
  default     = ""
}
