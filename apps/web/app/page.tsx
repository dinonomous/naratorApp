import type { Metadata } from "next";
import styles from "./_home/home.module.css";
import { Nav } from "./_home/Nav";
import { Hero } from "./_home/Hero";
import { HowItWorks } from "./_home/HowItWorks";
import { Narrators } from "./_home/Narrators";
import { Memory } from "./_home/Memory";
import { EditingRoom } from "./_home/EditingRoom";
import { Compare } from "./_home/Compare";
import { Pricing } from "./_home/Pricing";
import { Faq } from "./_home/Faq";
import { Final } from "./_home/Final";
import { Footer } from "./_home/Footer";

export const metadata: Metadata = {
  title: "Narrator — turn manhwa chapters into narrated recap videos",
  description:
    "Narrator turns a chapter into a narrated recap video: panels, cast, script, voice, music and thumbnail, all automatic. About twenty cents a chapter, bring your own AI key.",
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
      <Compare />
      <Pricing />
      <Faq />
      <Final />
      <Footer />
    </div>
  );
}
