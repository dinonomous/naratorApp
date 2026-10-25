// llms.txt (llmstxt.org): a Markdown map of the site for AI agents. Coding agents fetch it, which is the
// audience for the Claude Code / Codex guide. Built from the same data as the pages.
import { GUIDES } from "@/lib/guides";
import { SITE } from "@/lib/site";

export const dynamic = "force-static";

export function GET() {
  const link = (title: string, path: string, note: string) => `- [${title}](${SITE.url}${path}): ${note}`;
  const body = [
    `# ${SITE.name}`,
    "",
    `> ${SITE.description}`,
    "",
    `${SITE.descriptor}. Desktop app for Windows 10+ and macOS 13+ (Apple Silicon), in closed beta. Panels, faces, the English voice, text removal and the video render run locally for free; the AI model that reads panels and writes the script uses your own key (OpenRouter, Gemini, Sarvam) or your Claude or ChatGPT plan through Claude Code or Codex over MCP. No chapter limit.`,
    "",
    "## Guides",
    ...GUIDES.map((g) => link(g.title, `/guides/${g.slug}`, g.description)),
    "",
    "## Pages",
    link("Homepage", "/", "what Narrator does, pricing, comparison and FAQ"),
    link("Join the beta", "/beta", "apply for the closed beta"),
    link("Changelog", "/changelog", "what's new in each beta build"),
    link("About", "/about", "who makes Narrator and how to reach us"),
    link("Privacy", "/privacy", "what is collected and what never leaves your computer"),
    link("Terms", "/terms", "terms of use"),
    "",
    "## Optional",
    link("Full text", "/llms-full.txt", "every guide in one Markdown file"),
    "",
  ].join("\n");
  return new Response(body, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
}
