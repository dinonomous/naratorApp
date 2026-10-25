import type { Metadata } from "next";
import Link from "next/link";
import { BetaCta, ContentPage, prose } from "@/components/ContentPage";
import { SITE } from "@/lib/site";

export const metadata: Metadata = {
  title: "About",
  description: "Who makes Narrator, the manhwa recap video maker, and how to reach us.",
  alternates: { canonical: "/about" },
};

export default function About() {
  return (
    <ContentPage>
      <h1 className={prose.h1}>About Narrator</h1>
      <p className={prose.lede}>{SITE.description}</p>
      <p className={prose.p}>
        Narrator is made by {SITE.author}, an independent developer. It started as a way to make recap videos without spending an evening on
        every chapter, and it is now in closed beta with a small group of recap creators.
      </p>

      <h2 className={prose.h2}>How it works</h2>
      <p className={prose.p}>
        The app runs on your computer. Panel cutting, face matching, the English voice, text removal and the video render are all local and
        free. The script is written by the AI model you choose, on your own key or your Claude or ChatGPT plan.{" "}
        <Link href="/guides/how-to-make-a-manhwa-recap-video" className={prose.link}>
          See the full workflow
        </Link>
        .
      </p>

      <h2 className={prose.h2}>Contact</h2>
      <p className={prose.p}>
        Questions, bugs, partnerships or a rights issue:{" "}
        <a href={`mailto:${SITE.email}`} className={prose.link}>
          {SITE.email}
        </a>
        .
      </p>
      <BetaCta />
    </ContentPage>
  );
}
