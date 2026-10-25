import type { Metadata } from "next";
import Link from "next/link";
import { BetaCta, ContentPage, prose } from "@/components/ContentPage";
import { GUIDES } from "@/lib/guides";

export const metadata: Metadata = {
  title: "Guides",
  description:
    "How to make manhwa recap videos with Narrator: the workflow, costs, text removal, Claude Code and Codex, and how it compares.",
  alternates: { canonical: "/guides" },
};

export default function Guides() {
  return (
    <ContentPage>
      <h1 className={prose.h1}>Guides</h1>
      <ul className="mt-8 space-y-6">
        {GUIDES.map((g) => (
          <li key={g.slug}>
            <Link href={`/guides/${g.slug}`} className="text-lg font-semibold text-foreground underline-offset-2 hover:underline">
              {g.title}
            </Link>
            <p className="mt-1 text-muted-foreground">{g.description}</p>
          </li>
        ))}
      </ul>
      <BetaCta />
    </ContentPage>
  );
}
