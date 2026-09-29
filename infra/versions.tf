terraform {
  required_version = ">= 1.9"

  # HCP Terraform runs plan/apply from git (see docs/INFRA.md).
  cloud {
    organization = "narrator-infra"

    workspaces {
      name = "narator-infra"
    }
  }

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.0"
    }
    vercel = {
      source  = "vercel/vercel"
      version = "~> 5.0"
    }
  }
}
