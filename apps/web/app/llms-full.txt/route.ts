import { FAQ } from "@/components/home/data";
import { GUIDES, guideMarkdown } from "@/lib/guides";
import { SITE } from "@/lib/site";

export const dynamic = "force-static";

export function GET() {
  const body = [
    `# ${SITE.name}`,
    "",
    `> ${SITE.description}`,
    ...GUIDES.flatMap((g) => [
      "",
      "---",
      "",
      guideMarkdown(g, `${SITE.url}/guides/${g.slug}`).replace(/^# /, "## ").replace(/\n## /g, "\n### "),
    ]),
    "",
    "---",
    "",
    "## FAQ",
    ...FAQ.flatMap(({ q, a }) => ["", `### ${q}`, "", a]),
    "",
  ].join("\n");
  return new Response(body, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
}
