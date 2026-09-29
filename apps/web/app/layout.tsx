import type { Metadata } from "next";
import { Figtree, Newsreader } from "next/font/google";
import "./globals.css";

const figtree = Figtree({ variable: "--typeface-sans", subsets: ["latin"] });
const newsreader = Newsreader({ variable: "--typeface-serif", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Narator",
  description: "Sign in to Narator.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={`${figtree.variable} ${newsreader.variable} antialiased`}>{children}</body>
    </html>
  );
}
