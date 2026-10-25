import type { Metadata } from "next";
import { BetaCta, ContentPage, humanDate, prose } from "@/components/ContentPage";
import { CHANGELOG } from "@/lib/guides";

export const metadata: Metadata = {
  title: "Changelog",
  description: "What's new in each Narrator beta build.",
  alternates: { canonical: "/changelog" },
};

export default function Changelog() {
  return (
    <ContentPage>
      <h1 className={prose.h1}>Changelog</h1>
      <p className={prose.p}>What&apos;s new in each beta build. The app updates itself on Windows and tells you on macOS.</p>
      {CHANGELOG.map((r) => (
        <section key={r.version}>
          <h2 className={prose.h2}>
            {r.date ? `Version ${r.version}` : r.version}
            <span className="ml-3 text-sm font-normal text-muted-foreground">{r.date ? humanDate(r.date) : "In testing"}</span>
          </h2>
          <ul className={prose.list}>
            {r.items.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        </section>
      ))}
      <BetaCta />
    </ContentPage>
  );
}
