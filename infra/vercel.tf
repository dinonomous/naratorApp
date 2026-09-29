provider "vercel" {
  api_token = var.vercel_api_token
  team      = var.vercel_team_id
}

resource "vercel_project" "web" {
  name           = "narator-web"
  framework      = "nextjs"
  root_directory = "apps/web"

  git_repository = {
    type = "github"
    repo = var.github_repo
  }

  # `git diff --quiet` exits 0 (skip build) when neither path changed, non-zero
  # (build) otherwise — Vercel's documented Ignored Build Step convention.
  # Vercel runs it INSIDE root_directory, so paths are relative to apps/web:
  # repo-root paths match nothing there and every build gets skipped.
  ignore_command = "git diff --quiet HEAD^ HEAD -- . ../../pnpm-lock.yaml"
}

resource "vercel_project_domain" "narrator_web" {
  project_id = vercel_project.web.id
  domain     = "narrator.${var.domain}"
}

resource "vercel_project_environment_variable" "api_url" {
  project_id = vercel_project.web.id
  key        = "NEXT_PUBLIC_API_URL"
  value      = "https://narrator-api.${var.domain}"
  target     = ["production", "preview"]
  sensitive  = false
}

resource "vercel_project_environment_variable" "turnstile_sitekey" {
  project_id = vercel_project.web.id
  key        = "NEXT_PUBLIC_TURNSTILE_SITE_KEY"
  value      = cloudflare_turnstile_widget.narrator.sitekey
  target     = ["production", "preview"]
  sensitive  = false
}
