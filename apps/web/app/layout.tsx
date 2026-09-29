import type { Metadata } from "next";
import { Dela_Gothic_One, Figtree, Geist_Mono, Newsreader } from "next/font/google";
import "./globals.css";

const figtree = Figtree({ variable: "--typeface-sans", subsets: ["latin"] });
// style: both — the homepage's step cards set narrator dd text in italic.
const newsreader = Newsreader({
  variable: "--typeface-serif",
  subsets: ["latin"],
  style: ["normal", "italic"],
});
// Homepage-only fonts (SFX lettering + measured figures). Dela Gothic One
// ships a single weight, so it's required here.
const delaGothicOne = Dela_Gothic_One({ variable: "--typeface-display", subsets: ["latin"], weight: "400" });
const geistMono = Geist_Mono({ variable: "--typeface-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Narrator",
  description: "Turn manhwa, manhua and manga chapters into narrated recap videos.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body
        className={`${figtree.variable} ${newsreader.variable} ${delaGothicOne.variable} ${geistMono.variable} antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
