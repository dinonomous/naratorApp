import type { Metadata } from "next";
import { Dela_Gothic_One, Figtree, Geist_Mono, Newsreader } from "next/font/google";
import { Analytics } from "@vercel/analytics/next";
import { SITE } from "@/lib/site";
import "@/styles/globals.css";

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
// Mono is for small labels below the fold: not worth a preload competing with the hero.
const geistMono = Geist_Mono({ variable: "--typeface-mono", subsets: ["latin"], preload: false });

// Canonicals are set per page: one set here would be inherited by every page and point them all at the homepage.
export const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: { default: SITE.descriptor, template: `%s · ${SITE.name}` },
  description: SITE.description,
  applicationName: SITE.name,
  authors: [{ name: SITE.author }],
  openGraph: { type: "website", siteName: SITE.name, locale: "en_US" },
  twitter: { card: "summary_large_image" },
  // Search Console ownership (URL-prefix property). Removing it unverifies the site.
  verification: { google: "9j3l9SuWeUmZiA2Ra192L7NC7NjvKMB4rWLrJS4iMLA" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={`${figtree.variable} ${newsreader.variable} ${delaGothicOne.variable} ${geistMono.variable} antialiased`}>
        {children}
        <Analytics />
      </body>
    </html>
  );
}
