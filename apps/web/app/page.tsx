import type { Metadata } from "next";
import styles from "@/components/home/home.module.css";
import { Nav } from "@/components/home/Nav";
import { Hero } from "@/components/home/Hero";
import { HowItWorks } from "@/components/home/HowItWorks";
import { Narrators } from "@/components/home/Narrators";
import { Memory } from "@/components/home/Memory";
import { CleanFrames } from "@/components/home/CleanFrames";
import { Agents } from "@/components/home/Agents";
import { EditingRoom } from "@/components/home/EditingRoom";
import { Compare } from "@/components/home/Compare";
import { Pricing } from "@/components/home/Pricing";
import { Faq } from "@/components/home/Faq";
import { Final } from "@/components/home/Final";
import { Footer } from "@/components/home/Footer";
import { FAQ } from "@/components/home/data";
import { JsonLd, SITE } from "@/lib/site";

export const metadata: Metadata = {
  title: { absolute: `${SITE.descriptor}. Turn chapters into narrated recap videos` },
  description:
    "Narrator turns a chapter into a narrated recap video: panels, cast, script, voice, clean art, music and thumbnail, all automatic. About twenty cents a chapter on your own AI key, or run it from Claude Code or Codex on the plan you already pay for.",
  alternates: { canonical: "/" },
  openGraph: {
    url: "/",
    title: `${SITE.descriptor}. Turn chapters into narrated recap videos`,
    description: "Chapter in. Recap video out. Cast memory, five narrators, a full editor, and no chapter limit — bring your own AI key.",
  },
};

// No ratings until there are real reviews: Google penalises made-up ones.
const JSON_LD = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "SoftwareApplication",
      name: SITE.name,
      alternateName: SITE.descriptor,
      description: SITE.description,
      url: SITE.url,
      applicationCategory: "MultimediaApplication",
      applicationSubCategory: "Video recap maker",
      operatingSystem: "Windows 10 or later, macOS 13 or later (Apple Silicon)",
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "USD",
        description: "Free during the closed beta. You pay your own AI provider for what you run, about $0.20 a chapter.",
      },
      publisher: { "@id": `${SITE.url}/#org` },
    },
    { "@type": "Organization", "@id": `${SITE.url}/#org`, name: SITE.name, url: SITE.url, logo: `${SITE.url}/icon.png` },
    {
      "@type": "FAQPage",
      mainEntity: FAQ.map(({ q, a }) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
    },
  ],
};

export default function Home() {
  return (
    <div className={styles.site}>
      <JsonLd data={JSON_LD} />
      <Nav />
      <Hero />
      <HowItWorks />
      <Agents />
      <CleanFrames />
      <Narrators />
      <Memory />
      <EditingRoom />
      <Compare />
      <Pricing />
      <Faq />
      <Final />
      <Footer />
    </div>
  );
}
