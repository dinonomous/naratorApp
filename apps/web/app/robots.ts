import type { MetadataRoute } from "next";
import { SITE } from "@/lib/site";

// Search and answer bots are what get the site cited; the training bots let a model recommend it without
// searching. Nothing is disallowed: private pages carry noindex, which a crawler only sees if it may fetch them.
const AI_BOTS = [
  "OAI-SearchBot",
  "ChatGPT-User",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
  "GPTBot",
  "ClaudeBot",
  "Google-Extended",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: "/" },
      { userAgent: AI_BOTS, allow: "/" },
    ],
    sitemap: `${SITE.url}/sitemap.xml`,
  };
}
