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

export const metadata: Metadata = {
  title: "Narrator — turn manhwa chapters into narrated recap videos",
  description:
    "Narrator turns a chapter into a narrated recap video: panels, cast, script, voice, clean art, music and thumbnail, all automatic. About twenty cents a chapter on your own AI key, or run it from Claude Code or Codex on the plan you already pay for.",
  openGraph: {
    title: "Narrator — turn manhwa chapters into narrated recap videos",
    description: "Chapter in. Recap video out. Cast memory, five narrators, a full editor, and no chapter limit — bring your own AI key.",
  },
};

export default function Home() {
  return (
    <div className={styles.site}>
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
