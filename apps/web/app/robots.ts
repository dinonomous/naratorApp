import type { MetadataRoute } from "next";
import { SITE } from "@/lib/site";

// Account and sign-in flows have nothing to rank; the download page is unlisted during the closed beta.
const PRIVATE = ["/account", "/admin", "/consent", "/desktop", "/sign-in", "/download"];

// Search and answer bots are what get the site cited; the training bots let a model recommend it without
// searching. A named bot ignores the `*` group, so each group repeats the private paths.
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
      { userAgent: "*", allow: "/", disallow: PRIVATE },
      { userAgent: AI_BOTS, allow: "/", disallow: PRIVATE },
    ],
    sitemap: `${SITE.url}/sitemap.xml`,
  };
}
