import type { MetadataRoute } from "next";
import { GUIDES } from "@/lib/guides";
import { SITE } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
  const page = (path: string, lastModified?: string) => ({ url: `${SITE.url}${path}`, ...(lastModified && { lastModified }) });
  return [
    page("/"),
    page("/beta"),
    page("/guides"),
    ...GUIDES.map((g) => page(`/guides/${g.slug}`, g.updated)),
    page("/changelog"),
    page("/about"),
    page("/privacy", "2026-10-25"),
    page("/terms", "2026-10-25"),
  ];
}
