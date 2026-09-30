import type { Metadata } from "next";
import styles from "./_home/home.module.css";
import { Nav } from "./_home/Nav";
import { Hero } from "./_home/Hero";
import { HowItWorks } from "./_home/HowItWorks";
import { Narrators } from "./_home/Narrators";
import { Memory } from "./_home/Memory";
import { EditingRoom } from "./_home/EditingRoom";
import { LongRecaps } from "./_home/LongRecaps";
import { Compare } from "./_home/Compare";
import { Pricing } from "./_home/Pricing";
import { Faq } from "./_home/Faq";
import { Final } from "./_home/Final";
import { Footer } from "./_home/Footer";

export const metadata: Metadata = {
  title: "Narrator — turn manhwa chapters into narrated recap videos",
  description:
    "Narrator cuts a chapter into panels, learns the cast, writes and voices the narration, and renders a recap video ready for YouTube. About fifteen minutes and thirty cents a chapter, bring your own AI key.",
  openGraph: {
    title: "Narrator — turn manhwa chapters into narrated recap videos",
    description:
      "Chapter in. Recap video out. Cast memory, five narrators, a full editor, and no chapter limit — bring your own AI key.",
  },
};

export default function Home() {
  return (
    <div className={styles.site}>
      <Nav />
      <Hero />
      <HowItWorks />
      <Narrators />
      <Memory />
      <EditingRoom />
      <LongRecaps />
      <Compare />
      <Pricing />
      <Faq />
      <Final />
      <Footer />
    </div>
  );
}
